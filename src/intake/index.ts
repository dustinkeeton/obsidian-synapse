import { Plugin, TFile, normalizePath } from 'obsidian';
import type { TAbstractFile } from 'obsidian';
import { SynapseSettings } from '../settings';
import {
	NotificationManager,
	classifyUrl,
	ensureFolder,
	fetchArticleContent,
	isPathExcluded,
	noteIsGone,
	parseFrontmatter,
	redactError,
	serializeFrontmatter,
	stripUnresolvedLinks,
	writeNote,
} from '../shared';
import type { ModuleDeps, FeatureModule, ParsedNote } from '../shared';
import { CLAIM_CONFIRM_MS, IntakeClaims, withoutClaims } from './claim';
import { IntakeDispatcher } from './intake-dispatcher';
import {
	IntakeDeps,
	IntakeRoute,
	SYNAPSE_PROCESSED_AT_FLAG,
	SYNAPSE_PROCESSED_FLAG,
} from './types';

export { IntakeDispatcher } from './intake-dispatcher';
export { SYNAPSE_PROCESSING_PREFIX } from './claim';
export type {
	IntakeDeps,
	IntakeRoute,
} from './types';
export {
	SYNAPSE_PROCESSED_FLAG,
	SYNAPSE_PROCESSED_AT_FLAG,
} from './types';

/**
 * Fallback settle window (ms) used only when `intake.settleSeconds` is missing
 * or not a positive number. The configured default is 5s (`settleSeconds`, see
 * `DEFAULT_SETTINGS.intake`); this constant just guards a malformed setting so
 * the watcher always has a sane debounce. See {@link IntakeModule.scheduleFlush}.
 */
const DEBOUNCE_MS = 5000;

/** Startup catch-up scan delay (#462); lands after main.ts's 3s/5s startup checks. */
const CATCHUP_DELAY_MS = 7000;
/** Max un-stamped notes the catch-up scan schedules per session (oldest first). */
const CATCHUP_MAX_NOTES = 10;
/** Extra per-note delay so catch-up flushes fan out instead of bursting AI calls. */
const CATCHUP_STAGGER_MS = 2000;

/**
 * IntakeModule — watches a configurable intake folder and auto-processes new
 * notes (#111).
 *
 * Lifecycle mirrors the other feature modules (see src/tidy): `onload()`
 * registers two vault listeners (create + modify) when intake is enabled and
 * arms a one-shot startup catch-up scan for un-stamped notes (#462);
 * `onunload()` tears down every pending timer.
 *
 * Per the architecture rule this module imports only `obsidian` and
 * `src/shared/*`; all cross-module work (running the pipeline on a note,
 * elaborating a note, future transcription) goes through the injected
 * {@link IntakeDeps} bundle.
 *
 * Flow for a settled note:
 *   create/modify event → cheap synchronous guards → per-path debounce →
 *   flush() reads + parses the note → idempotency guard → claim the note for
 *   this device and wait for sync ({@link IntakeClaims}) → dispatcher.route →
 *   execute the branch → stamp `synapse-processed` (before any move) →
 *   optional move to `moveWhenDone`.
 */
export class IntakeModule implements FeatureModule {
	private plugin: Plugin;
	private getSettings: () => SynapseSettings;
	private notifications: NotificationManager;
	private deps: IntakeDeps;
	private readonly dispatcher = new IntakeDispatcher();

	/** Paths with a pending (debounced, not-yet-flushed) change. */
	private readonly pending = new Set<string>();
	/** Per-path debounce timer handles, so onunload can clear them all. */
	private readonly timers = new Map<string, number>();
	/**
	 * Notes currently being flushed/processed. Guards against the `modify`
	 * echo of our own writes re-entering flush. Holds the files, not their
	 * paths: Obsidian updates `path` in place when a phase renames the note.
	 */
	private readonly inFlight = new Set<TFile>();
	/** Paths whose processing failure has already been toasted this session (#462). */
	private readonly failureNotified = new Set<string>();
	/** Text each failed note had, so this device tries a text once per session. */
	private readonly failed = new Map<string, string>();
	private readonly claims: IntakeClaims;
	/** Startup catch-up scan timer handle (#462). */
	private catchupTimer: number | null = null;

	constructor(moduleDeps: ModuleDeps, deps: IntakeDeps, claimConfirmMs = CLAIM_CONFIRM_MS) {
		this.plugin = moduleDeps.plugin;
		this.getSettings = moduleDeps.getSettings;
		this.notifications = moduleDeps.notifications;
		this.deps = deps;
		this.claims = new IntakeClaims(moduleDeps.plugin.app, claimConfirmMs);
	}

	async onload(): Promise<void> {
		// Only watch when enabled and an intake folder is configured. An empty
		// folder must never fall back to watching the whole vault.
		if (!this.getSettings().intake.enabled) {
			return;
		}

		this.plugin.registerEvent(
			this.plugin.app.vault.on('create', (file) => this.handleEvent(file, 'create')),
		);
		this.plugin.registerEvent(
			this.plugin.app.vault.on('modify', (file) => this.handleEvent(file, 'modify')),
		);

		// Catch-up scan (#462): synced-in or previously failed notes fire no event.
		this.plugin.app.workspace.onLayoutReady(() => {
			this.catchupTimer = window.setTimeout(() => {
				this.catchupTimer = null;
				void this.catchUp();
			}, CATCHUP_DELAY_MS);
		});
	}

	onunload(): void {
		if (this.catchupTimer !== null) {
			window.clearTimeout(this.catchupTimer);
			this.catchupTimer = null;
		}
		for (const handle of this.timers.values()) {
			window.clearTimeout(handle);
		}
		this.timers.clear();
		this.pending.clear();
		this.inFlight.clear();
		this.failureNotified.clear();
		this.failed.clear();
		this.claims.dispose();
	}

	/** Schedule un-stamped intake notes oldest-first, capped and staggered; never resets a pending path. */
	private async catchUp(): Promise<void> {
		const settings = this.getSettings();
		if (!settings.intake.enabled) {
			return;
		}

		const candidates = this.plugin.app.vault
			.getMarkdownFiles()
			.filter(
				(file) =>
					this.isInIntakeFolder(file.path, settings.intake.intakeFolder) &&
					!isPathExcluded(file.path, 'intake', settings) &&
					!this.pending.has(file.path) &&
					!this.isInFlight(file.path),
			)
			.sort((a, b) => a.stat.mtime - b.stat.mtime);

		let scheduled = 0;
		for (const file of candidates) {
			if (scheduled >= CATCHUP_MAX_NOTES) {
				break;
			}
			if (await this.isFileProcessed(file)) {
				continue;
			}
			this.scheduleFlush(file.path, scheduled * CATCHUP_STAGGER_MS);
			scheduled++;
		}
	}

	/** Read-only stamp check; a read failure counts as processed so catch-up never toasts. */
	private async isFileProcessed(file: TFile): Promise<boolean> {
		try {
			const content = await this.plugin.app.vault.read(file);
			return this.isProcessed(parseFrontmatter(content).frontmatter);
		} catch {
			return true;
		}
	}

	/**
	 * Cheap synchronous gatekeeper run on every vault event, before any async
	 * work. Order is deliberately cheapest-first. Anything that passes is
	 * debounced; everything else is ignored outright.
	 *
	 * Two kinds of paths get through: notes inside the intake folder (create or
	 * modify), and — when `adoptSharedCaptures` is on (#455) — newly CREATED
	 * root-level notes, which is where Obsidian's mobile share receiver drops
	 * captures when "Default location for new notes" is the vault root. The
	 * flush step decides whether a root note is actually a bare-URL capture.
	 */
	private handleEvent(file: TAbstractFile, kind: 'create' | 'modify'): void {
		if (!(file instanceof TFile) || file.extension !== 'md') {
			return;
		}

		const settings = this.getSettings().intake;
		if (!settings.enabled) {
			return;
		}

		if (!this.isInIntakeFolder(file.path, settings.intakeFolder)) {
			if (!this.isAdoptionCandidate(file.path, kind)) {
				return;
			}
		}

		// Path exclusion (#307): never auto-process a watched note that an
		// exclusion rule hides from `intake`. Silent — this is an event-driven
		// gatekeeper, additive to the capture-log guard above.
		if (isPathExcluded(file.path, 'intake', this.getSettings())) {
			return;
		}

		// Suppress the self-echo from our own writes.
		if (this.isInFlight(file.path)) {
			return;
		}

		// Edited content deserves a fresh failure toast (#462).
		if (kind === 'modify') {
			this.failureNotified.delete(file.path);
		}

		this.scheduleFlush(file.path);
	}

	private isInFlight(path: string): boolean {
		return [...this.inFlight].some((file) => file.path === path);
	}

	/**
	 * True when a path outside the intake folder may still enter the pipeline
	 * as a shared capture (#455): the feature is on, an intake folder is
	 * configured to adopt INTO, the event is a `create` (never a modify — we
	 * don't chase edits to existing root notes), and the note sits at the vault
	 * root (no `/`). Content checks happen later in {@link maybeAdoptCapture}.
	 */
	private isAdoptionCandidate(path: string, kind: 'create' | 'modify'): boolean {
		const settings = this.getSettings().intake;
		return (
			settings.adoptSharedCaptures === true &&
			kind === 'create' &&
			!path.includes('/') &&
			settings.intakeFolder.trim().length > 0
		);
	}

	/**
	 * True when `path` lives inside the configured intake folder. Mirrors
	 * getMarkdownFiles' membership rule (`startsWith(normalized + '/')`) so
	 * subpaths are handled consistently. An empty/whitespace folder matches
	 * nothing — we never watch the whole vault.
	 *
	 * The capture-log subfolder (`‹intakeFolder›/‹captureLogFolder›`, #224) is
	 * explicitly excluded so our own breadcrumbs — which live under the intake
	 * folder — are NEVER ingested. Without this the watcher would re-process
	 * every breadcrumb and, since breadcrumbs contain a link that organize would
	 * try to move, spin into an infinite ingest loop.
	 */
	private isInIntakeFolder(path: string, intakeFolder: string): boolean {
		if (!intakeFolder || intakeFolder.trim().length === 0) {
			return false;
		}
		const normalized = normalizePath(intakeFolder);
		if (!path.startsWith(normalized + '/')) {
			return false;
		}

		const captureLogPath = this.captureLogPath(normalized);
		if (
			captureLogPath !== null &&
			(path === captureLogPath || path.startsWith(captureLogPath + '/'))
		) {
			return false;
		}

		return true;
	}

	/**
	 * Absolute vault path of the capture-log subfolder for a given (already
	 * normalized) intake folder, or null when no capture-log folder is
	 * configured. Single source of truth for both the listener exclusion
	 * (above) and where breadcrumbs are written (#224).
	 */
	private captureLogPath(normalizedIntakeFolder: string): string | null {
		const folder = this.getSettings().intake.captureLogFolder;
		if (!folder || folder.trim().length === 0) {
			return null;
		}
		return normalizePath(`${normalizedIntakeFolder}/${folder.trim()}`);
	}

	/**
	 * Debounce a path against the configured settle window: (re)start its timer
	 * on every event so processing fires only after the note has been quiet for
	 * the full window. This coalesces a create immediately followed by a modify
	 * (the share-to-vault pattern) AND defers a note whose content is still
	 * arriving (chunked sync, the user still typing) — see #222.
	 */
	private scheduleFlush(path: string, extraDelayMs = 0): void {
		if (this.claims.disposed) {
			return;
		}
		this.pending.add(path);

		const existing = this.timers.get(path);
		if (existing !== undefined) {
			window.clearTimeout(existing);
		}

		const handle = window.setTimeout(() => {
			this.timers.delete(path);
			this.pending.delete(path);
			void this.flush(path);
		}, this.settleWindowMs() + extraDelayMs);

		this.timers.set(path, handle);
	}

	/**
	 * Resolve the settle window in ms from `intake.settleSeconds`, falling back
	 * to {@link DEBOUNCE_MS} when the setting is missing or not a positive
	 * number. Read fresh on every schedule so changing the setting takes effect
	 * immediately, without reloading the watcher.
	 */
	private settleWindowMs(): number {
		const seconds = this.getSettings().intake.settleSeconds;
		if (typeof seconds === 'number' && seconds > 0) {
			return seconds * 1000;
		}
		return DEBOUNCE_MS;
	}

	/**
	 * Resolve, read, route, and process a single settled note. Skips silently
	 * if the file vanished or is already processed. Errors are surfaced via a
	 * notice and leave the note un-stamped so it can be retried.
	 */
	private async flush(path: string): Promise<void> {
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			return;
		}

		// A settled path OUTSIDE the intake folder can only have been scheduled
		// as an adoption candidate (#455): adopt-or-ignore, never process here.
		if (!this.isInIntakeFolder(path, this.getSettings().intake.intakeFolder)) {
			await this.maybeAdoptCapture(file);
			return;
		}

		this.inFlight.add(file);
		try {
			const before = await this.readIfOurs(file);
			if (!before || !(await this.claims.claim(file))) {
				return;
			}
			// Another device's claim, or its finished note, may have synced in over ours.
			const settled = await this.readIfOurs(file);
			if (!settled || this.claims.disposed) {
				return;
			}
			// An edit during the wait fired no debounce (in flight), and one synced in can erase the claim.
			if (!this.claims.heldHere(settled.content) || withoutClaims(settled.content) !== withoutClaims(before.content)) {
				this.scheduleFlush(file.path);
				return;
			}

			const route = this.dispatcher.route(file, settled.parsed);
			await this.execute(file, route);
			this.failed.delete(path);
		} catch (error) {
			if (await noteIsGone(this.plugin.app, file)) {
				console.warn('[Synapse] Intake stopped: the note was moved or deleted mid-run:', redactError(error));
				return;
			}
			// Do NOT stamp on failure — leave the note retriable.
			this.reportFailure(path, file.basename, error);
			await this.releaseFailed(file);
		} finally {
			this.inFlight.delete(file);
		}
	}

	/** The note when this device may process it, else null. Re-schedules a note another device holds. */
	private async readIfOurs(file: TFile): Promise<{ content: string; parsed: ParsedNote } | null> {
		const content = await this.plugin.app.vault.read(file);
		const parsed = parseFrontmatter(content);

		// Idempotency: never reprocess a note we've already stamped.
		if (this.isProcessed(parsed.frontmatter)) {
			return null;
		}

		const heldMs = this.claims.heldElsewhereFor(content);
		if (heldMs > 0) {
			this.scheduleFlush(file.path, heldMs);
			return null;
		}

		// Two devices retrying on each other's release would never end.
		if (this.failed.get(file.path) === withoutClaims(content)) {
			return null;
		}
		return { content, parsed };
	}

	/** Give up the claim on a failed note, so another device can try it at once. */
	private async releaseFailed(file: TFile): Promise<void> {
		try {
			await this.claims.release(file);
			this.failed.set(file.path, withoutClaims(await this.plugin.app.vault.read(file)));
		} catch (error) {
			console.warn('[Synapse] Could not release an intake note:', redactError(error));
		}
	}

	/** Toast a note's processing failure once per session; repeats only log (#462). */
	private reportFailure(path: string, basename: string, error: unknown): void {
		const message = `Intake processing failed for ${basename}`;
		if (this.failureNotified.has(path)) {
			console.warn(`[Synapse] ${message} (already reported this session): ${redactError(error)}`);
			return;
		}
		this.failureNotified.add(path);
		this.notifications.notifyError(message, error);
	}

	/**
	 * Adopt a shared capture (#455): move a settled root-level note into the
	 * intake folder when its body is a bare, classifiable URL — the exact shape
	 * Obsidian's mobile share receiver produces — then re-schedule it so the
	 * normal watcher/debounce path processes it from its new home. Anything
	 * else (prose, multiple URLs, an unclassifiable link, an already-stamped
	 * note) is left untouched where the user created it.
	 */
	private async maybeAdoptCapture(file: TFile): Promise<void> {
		const settings = this.getSettings().intake;
		if (!settings.adoptSharedCaptures) {
			return;
		}

		try {
			const content = await this.plugin.app.vault.read(file);
			const parsed = parseFrontmatter(content);
			if (this.isProcessed(parsed.frontmatter)) {
				return;
			}

			const url = this.dispatcher.bareUrl(parsed.body);
			if (url === null || classifyUrl(url).type === 'unknown') {
				return;
			}

			await this.moveNote(file, settings.intakeFolder.trim());
			// renameFile mutates file.path in place; hand the note to the normal
			// intake debounce from its new path (a rename fires no create/modify
			// event, so without this the adopted note would sit unprocessed).
			this.scheduleFlush(file.path);
		} catch (error) {
			this.notifications.notifyError(
				`Could not adopt shared capture ${file.basename}`,
				error,
			);
		}
	}

	/**
	 * True when the note's frontmatter already carries the processed flag.
	 * Accepts both the canonical boolean `true` and a string `'true'` so a
	 * hand-written flag (or YAML that round-trips the value as a string) still
	 * makes processing idempotent.
	 */
	private isProcessed(frontmatter: Record<string, unknown>): boolean {
		const flag = frontmatter[SYNAPSE_PROCESSED_FLAG];
		return flag === true || flag === 'true';
	}

	/**
	 * Execute a resolved route, then (on success) stamp the processed flag and
	 * optionally move the note. Throws on processing failure so flush() can
	 * surface it and skip stamping.
	 *
	 * Every content-bearing branch ends in the full `fireOnFile` pipeline whose
	 * last phase (organize) is the primary, content-aware mover — it relocates
	 * the note to its proper vault folder (#223). We capture the note's path
	 * BEFORE running the pipeline so post-processing we can tell whether organize
	 * moved it out of the intake folder; that signal drives both the
	 * `moveWhenDone` fallback and (#224) the breadcrumb capture log.
	 */
	private async execute(
		file: TFile,
		route: IntakeRoute,
	): Promise<void> {
		// Organize mutates `file.path` in place on rename, so snapshot it now.
		const originalPath = file.path;

		switch (route.kind) {
			case 'transcription':
				// #112/#184 — tiered URL transcription appends the transcript to
				// the note (throws when no tier can handle it, leaving the note
				// un-stamped/retriable), then the full pipeline enriches and
				// organizes the now-content-bearing note like the article branch.
				await this.deps.transcribeUrlToNote(route.url, route.mediaType, file);
				await this.deps.fireOnFile(file);
				break;

			case 'article': {
				const articleContent = await fetchArticleContent(route.url);
				await this.appendArticleContent(file, articleContent);
				// Run the full pipeline on the now-fleshed-out note. fireOnFile
				// runs elaboration as phase 1 and organize as the last phase, so
				// there is no separate elaborate-then-stop step anymore (#223).
				await this.deps.fireOnFile(file);
				break;
			}

			case 'general':
				await this.deps.fireOnFile(file);
				break;
		}

		const movedOut = await this.markProcessedAndMaybeMove(file, originalPath);

		// Leave a breadcrumb only when the note actually left the intake folder
		// (organize, or the moveWhenDone fallback, relocated it). No move → the
		// note is still browsable in the intake folder, so nothing to log (#224).
		if (movedOut && this.getSettings().intake.captureLog) {
			await this.writeCaptureBreadcrumb(originalPath, file.path);
		}
	}

	/**
	 * Append fetched readable article content to the note body, preserving any
	 * existing frontmatter via parse/serialize. Re-reads the file so we append
	 * to its current on-disk state rather than a stale buffer.
	 */
	private async appendArticleContent(
		file: TFile,
		articleContent: string,
	): Promise<void> {
		if (!articleContent.trim()) {
			return;
		}

		const article = stripUnresolvedLinks(articleContent.trim(), this.plugin.app.metadataCache, file.path);
		await this.plugin.app.vault.process(file, (current) => {
			const parsed = parseFrontmatter(current);
			const newBody = `${parsed.body.trimEnd()}\n\n${article}\n`;
			return serializeFrontmatter(parsed.frontmatter, newBody);
		});
	}

	/**
	 * Stamp the processed flag (when enabled), then apply `moveWhenDone` as a
	 * FALLBACK mover only. Organize (run inside `fireOnFile`) is the primary,
	 * content-aware mover, but it relocates a note only under organize
	 * auto-accept; otherwise it leaves a pending proposal. So `moveWhenDone` runs only when
	 * organize did NOT move the note out of the intake folder, guaranteeing a
	 * note never gets stuck in the intake folder while avoiding a double move
	 * for notes organize already relocated (#223).
	 *
	 * Stamping happens first so idempotency survives any subsequent move and the
	 * move's own rename echo. Returns whether the note ended up moved out of the
	 * intake folder, so the caller can drive the breadcrumb capture log (#224).
	 *
	 * `originalPath` is the note's path captured BEFORE processing (organize
	 * mutates `file.path` in place on rename).
	 */
	private async markProcessedAndMaybeMove(
		file: TFile,
		originalPath: string,
	): Promise<boolean> {
		const settings = this.getSettings().intake;

		// Stamp first — this lands on the note's *current* path (post-organize).
		// If organize moved it out of the intake folder, isInIntakeFolder rejects
		// the resulting modify echo; if it stayed in the folder, the
		// inFlight guard suppresses the echo.
		if (settings.markProcessed) {
			await this.stampProcessed(file);
		} else {
			await this.claims.release(file);
		}

		let movedOut = this.movedOutOfIntake(originalPath, file.path);

		// Fallback mover: only when organize left the note inside the intake
		// folder (pending proposal / no-op). Skipped entirely when organize
		// already relocated the note, which also fixes the prior general-branch
		// double move.
		if (!movedOut) {
			const destination = settings.moveWhenDone;
			if (destination && destination.trim().length > 0) {
				await this.moveNote(file, destination.trim());
				movedOut = this.movedOutOfIntake(originalPath, file.path);
			}
		}

		return movedOut;
	}

	/**
	 * True when a note that started under the intake folder no longer lives
	 * there — i.e. organize (or the `moveWhenDone` fallback) relocated it out of
	 * the intake folder. The single source of truth for the "left the inbox?"
	 * signal, reused by the `moveWhenDone` fallback and the breadcrumb log (#224).
	 */
	private movedOutOfIntake(originalPath: string, currentPath: string): boolean {
		const intakeFolder = this.getSettings().intake.intakeFolder;
		return (
			this.isInIntakeFolder(originalPath, intakeFolder) &&
			!this.isInIntakeFolder(currentPath, intakeFolder)
		);
	}

	/** Write `synapse-processed: true` + an ISO timestamp into frontmatter, replacing any claim. */
	private async stampProcessed(file: TFile): Promise<void> {
		await this.plugin.app.vault.process(file, (content) => {
			const parsed = parseFrontmatter(withoutClaims(content));
			parsed.frontmatter[SYNAPSE_PROCESSED_FLAG] = true;
			parsed.frontmatter[SYNAPSE_PROCESSED_AT_FLAG] = new Date().toISOString();
			return serializeFrontmatter(parsed.frontmatter, parsed.body);
		});
	}

	/**
	 * Move the note into `destination`, creating the folder if needed and
	 * using fileManager.renameFile so inbound links stay intact.
	 */
	private async moveNote(file: TFile, destination: string): Promise<void> {
		const folder = normalizePath(destination);
		await ensureFolder(this.plugin.app, folder);

		const targetPath = normalizePath(`${folder}/${file.name}`);
		if (targetPath === file.path) {
			return;
		}

		await this.plugin.app.fileManager.renameFile(file, targetPath);
	}

	/**
	 * Drop a dated breadcrumb into the capture-log subfolder linking to a note
	 * that was just organized out of the intake folder (#224). The file is
	 * `‹intakeFolder›/‹captureLogFolder›/‹YYYY-MM-DD› — ‹sanitized title›.md`
	 * and holds a wiki-link to the moved note plus small metadata.
	 *
	 * The breadcrumb is stamped `synapse-processed: true` as defense-in-depth:
	 * the capture-log subfolder is already excluded from the watcher
	 * (isInIntakeFolder), but the stamp guarantees it is skipped even if that
	 * exclusion were ever bypassed.
	 *
	 * Collision policy (#227): the breadcrumb filename is `<date> — <sanitized
	 * title>.md`, so two DIFFERENT notes that sanitize to the same title and are
	 * organized on the same day would otherwise resolve to the same path — and
	 * `writeNote` overwrites, silently losing one capture-log entry. To avoid
	 * that data loss we disambiguate cross-note collisions with a uniqueness
	 * suffix (` (2)`, ` (3)`, …) — see {@link resolveBreadcrumbPath}.
	 * Re-processing the SAME note (same destination) deliberately reuses and
	 * overwrites its own breadcrumb rather than suffix-spamming.
	 *
	 * `movedPath` is the note's current (organized) path; `originalPath` its
	 * pre-processing path inside the intake folder.
	 */
	private async writeCaptureBreadcrumb(
		originalPath: string,
		movedPath: string,
	): Promise<void> {
		const intakeFolder = normalizePath(this.getSettings().intake.intakeFolder);
		const logFolder = this.captureLogPath(intakeFolder);
		if (logFolder === null) {
			return;
		}

		const date = new Date().toISOString().split('T')[0];
		const title = this.sanitizeTitle(this.basenameOf(movedPath));

		const body = [
			this.wikiLink(movedPath),
			'',
			`- captured: ${date}`,
			`- from: ${originalPath}`,
			`- moved to: ${movedPath}`,
			'',
		].join('\n');
		const content = serializeFrontmatter(
			{ [SYNAPSE_PROCESSED_FLAG]: true },
			body,
		);

		await ensureFolder(this.plugin.app, logFolder);
		const breadcrumbPath = await this.resolveBreadcrumbPath(
			logFolder,
			date,
			title,
			movedPath,
		);
		await writeNote(this.plugin.app, breadcrumbPath, content);
	}

	/**
	 * Resolve a non-clobbering path for a breadcrumb (#227). The base path is
	 * `‹logFolder›/‹date› — ‹title›.md`; if that is free we use it. If a file
	 * already lives there we keep it ONLY when it is this same note's breadcrumb
	 * (its `moved to:` trail equals `movedPath`), so re-processing a note
	 * overwrites its own breadcrumb idempotently. Otherwise a DIFFERENT note
	 * sanitized to the same dated title — we bump a uniqueness suffix (` (2)`,
	 * ` (3)`, …) until we find a free slot or this note's own breadcrumb, so two
	 * distinct captures never clobber each other.
	 */
	private async resolveBreadcrumbPath(
		logFolder: string,
		date: string,
		title: string,
		movedPath: string,
	): Promise<string> {
		const base = `${logFolder}/${date} — ${title}`;
		for (let n = 1; ; n++) {
			const candidate = normalizePath(
				n === 1 ? `${base}.md` : `${base} (${n}).md`,
			);
			const existing =
				this.plugin.app.vault.getAbstractFileByPath(candidate);
			if (!(existing instanceof TFile)) {
				return candidate; // free slot
			}
			if (await this.breadcrumbTargets(existing, movedPath)) {
				return candidate; // this note's own breadcrumb → overwrite in place
			}
			// A different note collided on the same dated title — try the next
			// suffix so its capture-log entry is never lost.
		}
	}

	/**
	 * True when an existing breadcrumb file points at `movedPath` — i.e. it is
	 * the breadcrumb for this same moved note (its `- moved to:` trail matches).
	 * Used to distinguish an idempotent re-process of the same note (overwrite)
	 * from a genuine cross-note title collision (suffix). Reads defensively:
	 * any read failure is treated as "not ours" so we fall through to a suffix
	 * rather than risk clobbering another note's breadcrumb.
	 */
	private async breadcrumbTargets(
		file: TFile,
		movedPath: string,
	): Promise<boolean> {
		try {
			const content = await this.plugin.app.vault.read(file);
			return content.includes(`- moved to: ${movedPath}\n`);
		} catch {
			return false;
		}
	}

	/** Basename (no extension) of a vault path, e.g. `A/B/note.md` → `note`. */
	private basenameOf(path: string): string {
		return path.replace(/\.md$/, '').split('/').pop() || path;
	}

	/**
	 * Build an Obsidian wiki-link to a path as `[[basename]]`.
	 */
	private wikiLink(path: string): string {
		return `[[${this.basenameOf(path)}]]`;
	}

	/**
	 * Sanitize a note title for use in a filename — the same rule used for video
	 * download filenames (`src/video`): strip to `[a-zA-Z0-9-_ ]`, trim, cap
	 * length. Falls back to `note` when nothing printable survives.
	 */
	private sanitizeTitle(title: string): string {
		const cleaned = title
			.replace(/[^a-zA-Z0-9-_ ]/g, '')
			.trim()
			.slice(0, 60);
		return cleaned.length > 0 ? cleaned : 'note';
	}
}

// Settings section renderer (#243)
export { renderIntakeSettings } from './settings-section';
