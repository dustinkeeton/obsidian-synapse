import type { Plugin } from 'obsidian';
import { TFile } from 'obsidian';
import type { SynapseSettings } from '../settings';
import type { CommandRegistrar } from '../commands';
import type { NotificationManager, CheckpointManager, ModuleDeps, FeatureModule, NoteOperationQueue } from '../shared';
import { jobOpId, runUnlessGone } from '../shared';
import type { AcceptResult, CacheUse, DeferredTask, CheckpointWorkItem } from '../shared';
import { acceptApplied, acceptNotApplied, acceptWrote, PROPOSAL_NOT_FOUND, PROPOSAL_NOT_PENDING, SOURCE_NOTE_MISSING } from '../shared';
import type { RemProposal, RemLinkCandidate } from './types';
import { generateId, getMarkdownFiles, linkpathFor, openScanFolderPicker, fireAndForget, isPathExcluded, matchesExcludeTag, findMatchingRule, redactError, reviewAction, trackAiCache, withCacheReport, settleOnThrow, type ScanTarget, scanScopeLabel, toScanScope } from '../shared';
import { MentionScanner } from './mention-scanner';
import { withoutSkipRegions } from './skip-regions';
import { RemLaneError, SemanticMatcher } from './semantic-matcher';
import { RemApplier, type RemApplyResult } from './rem-applier';
import { withoutOverlaps } from './overlaps';
import { RemStore } from './rem-store';

export type { RemProposal, RemLinkCandidate, RemOccurrence, RemSettings } from './types';

const LANE_SKIP_NOTICE = 'Skipped REM for this note: the System 1 lane failed. Try again later.';

function laneSkipNote(skipped: number): string {
	return skipped > 0 ? `, ${skipped} skipped after a System 1 lane failure` : '';
}

/**
 * REM (Re-link & Enrich Mappings) module.
 * Discovers linkable references in note text and proposes in-place [[wikilink]] insertions.
 */
export class RemModule implements FeatureModule {
	private plugin: Plugin;
	private getSettings: () => SynapseSettings;
	private notifications: NotificationManager;
	private checkpointManager: CheckpointManager;
	private registrar: CommandRegistrar;
	private noteQueue: NoteOperationQueue;
	private store: RemStore;
	private scanner: MentionScanner;
	private semanticMatcher: SemanticMatcher;
	private applier: RemApplier;

	/** Optional callback to refresh the unified proposal view. */
	onViewRefreshNeeded: (() => Promise<void>) | null = null;

	/** Optional callback to open the unified proposal view. Wired by main.ts (#340). */
	onOpenProposalView: (() => void) | null = null;

	/**
	 * Live accessor for the REM auto-accept flag (#228). Wired by main.ts to
	 * `() => this.settings.autoAccept.rem`. Defaults to "never auto-accept".
	 * NOTE: REM auto-accept REWRITES note body text (inserts [[wikilinks]]).
	 */
	private shouldAutoAccept: () => boolean = () => false;

	constructor(deps: ModuleDeps, shouldAutoAccept?: () => boolean) {
		this.plugin = deps.plugin;
		this.getSettings = deps.getSettings;
		this.notifications = deps.notifications;
		this.checkpointManager = deps.checkpointManager;
		this.registrar = deps.registrar;
		this.noteQueue = deps.noteQueue;
		if (shouldAutoAccept) this.shouldAutoAccept = shouldAutoAccept;
		this.store = new RemStore(this.plugin.app, this.getSettings);
		this.scanner = new MentionScanner(this.plugin.app, this.getSettings);
		this.semanticMatcher = new SemanticMatcher(this.plugin.app, this.getSettings);
		this.applier = new RemApplier((path) => linkpathFor(this.plugin.app, path));
	}

	async onload(): Promise<void> {
		await this.store.init();

		// Command: scan current note
		this.registrar.register('rem-current-note', this.getSettings().rem.enabled, {
			editorCallback: async (_editor, ctx) => {
				if (ctx.file) {
					await this.remScanNote(ctx.file.path);
				}
			},
		});

		// Command: scan directory
		this.registrar.register('rem-directory', this.getSettings().rem.enabled, {
			callback: () => {
				openScanFolderPicker(this.plugin.app, (scope) => {
					fireAndForget(this.remScanDirectory(scope), 'Discover REM links in folder', { notifications: this.notifications });
				});
			},
		});
	}

	onunload(): void {
		// No timers or events to clean up
	}

	/** Keeps proposals and their link targets pointing at a renamed or moved note or folder (#654). */
	async followRename(oldPath: string, newPath: string): Promise<void> {
		if (await this.store.followRename(oldPath, newPath)) await this.refreshView();
	}

	/**
	 * Gather link candidates for a note: literal title/alias matches (down-weighted
	 * by `titleMatchWeight`) merged with always-on semantic matches, re-ranked by
	 * confidence, overlapping anchors dropped, and capped at `maxLinksPerNote` (#380).
	 * Returns `null` when the System 1 lane failed for the note, which is then skipped (#566).
	 */
	private async gatherCandidates(file: TFile, content: string, cacheUse: CacheUse): Promise<RemLinkCandidate[] | null> {
		const s = this.getSettings().rem;
		// Phase 1 — literal title/alias matches, down-weighted from their raw 1.0 so a
		// title coincidence can't automatically outrank a content-relevant link.
		const literal = this.scanner.scan(file, content, s.maxLinksPerNote)
			.map(c => ({ ...c, confidence: c.confidence * s.titleMatchWeight }));
		// Phase 2 — semantic matching, always on, given the full link budget.
		const already = new Set(literal.map(c => c.targetPath));
		let semantic: RemLinkCandidate[];
		try {
			semantic = (await this.semanticMatcher.match(file, content, already, s.maxLinksPerNote, trackAiCache(cacheUse)))
				.filter(c => c.confidence >= s.confidenceThreshold);
		} catch (error) {
			if (!(error instanceof RemLaneError)) throw error;
			console.warn('[Synapse REM] Skipped a note after a System 1 lane failure:', redactError(error));
			return null;
		}
		const ranked = [...literal, ...withoutSkipRegions(semantic, content)].sort((a, b) => b.confidence - a.confidence);
		return withoutOverlaps(ranked).slice(0, s.maxLinksPerNote);
	}

	private buildProposal(sourceNotePath: string, candidates: RemLinkCandidate[]): RemProposal {
		const lane = candidates.find(c => c.lane)?.lane;
		return {
			id: generateId(),
			sourceNotePath,
			createdAt: new Date().toISOString(),
			candidates,
			status: 'pending',
			...(lane ? { lane } : {}),
		};
	}

	/**
	 * Scan a single note for linkable mentions, holding the note's queue slot.
	 * `options.postOp` (automatic post-op run) silences info notices, the result toast and auto-accept notices (#585).
	 */
	async remScanNote(filePath: string, options?: { postOp?: boolean }): Promise<RemProposal | null> {
		return this.noteQueue.run(filePath, () => this.scanNote(filePath, options));
	}

	/** Single-note scan core, already holding the note's queue slot. */
	private async scanNote(filePath: string, options?: { postOp?: boolean }): Promise<RemProposal | null> {
		const info = (message: string) => { if (!options?.postOp) this.notifications.info(message); };
		const file = this.plugin.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) {
			info('File not found');
			return null;
		}

		const tFile = file;
		if (this.isExcluded(tFile)) {
			const rule = findMatchingRule(tFile.path, 'rem', this.getSettings());
			info(
				rule
					? `Skipped — "${tFile.path}" is excluded by rule "${rule.pattern}"`
					: 'Note is excluded from REM scanning (excluded tag)'
			);
			return null;
		}

		const endTracking = this.notifications.trackInProgress(`Finding links in ${tFile.basename}`, { kind: 'rem', target: filePath });
		try {
			return await this.scanIncludedNote(tFile, filePath, options);
		} finally {
			endTracking();
		}
	}

	private async scanIncludedNote(tFile: TFile, filePath: string, options?: { postOp?: boolean }): Promise<RemProposal | null> {
		const info = (message: string) => { if (!options?.postOp) this.notifications.info(message); };
		const content = await this.plugin.app.vault.read(tFile);

		const cacheUse: CacheUse = {};
		const allCandidates = await this.gatherCandidates(tFile, content, cacheUse);

		if (allCandidates === null) {
			info(LANE_SKIP_NOTICE);
			return null;
		}

		if (allCandidates.length === 0) {
			info(withCacheReport('No linkable mentions found', [cacheUse]));
			return null;
		}

		const proposal = this.buildProposal(tFile.path, allCandidates);

		await this.store.save(proposal);
		// Review action only when the proposal stays pending — auto-accept
		// (applied right after) inserts the links, leaving nothing to review (#366).
		if (!options?.postOp) {
			this.notifications.success(
				withCacheReport(`Found ${allCandidates.length} linkable mention${allCandidates.length === 1 ? '' : 's'}`, [cacheUse]),
				undefined,
				reviewAction({
					generated: true,
					shouldAutoAccept: this.shouldAutoAccept,
					openProposalView: this.onOpenProposalView,
				})
			);
		}

		// Single-note path: auto-accept the whole proposal if enabled (#228); post-op stays silent (#585).
		await this.maybeAutoAccept(proposal, options?.postOp);

		await this.refreshView();
		return proposal;
	}

	/**
	 * Scan all markdown files in a directory (or vault root) with checkpoint support.
	 */
	async remScanDirectory(target?: ScanTarget, _skipConfirmation = false, onlyFile?: TFile): Promise<number> {
		const folderLabel = scanScopeLabel(target);
		const scopeSuffix = toScanScope(target).recursive ? '' : ` in ${folderLabel}`;
		let allFiles = getMarkdownFiles(this.plugin.app, target);
		// Per-file scoping (#111): narrow to the single requested note.
		if (onlyFile) allFiles = allFiles.filter(f => f.path === onlyFile.path);

		// Filter out excluded files
		const eligible = allFiles.filter(f => !this.isExcluded(f));

		if (eligible.length === 0) {
			this.notifications.info('No eligible files found');
			return 0;
		}

		const op = this.notifications.startOperation(
			`REM scanning ${eligible.length} notes${scopeSuffix}`,
			jobOpId('rem-directory-scan', target), { kind: 'rem', target: folderLabel ?? 'Whole vault' }
		);
		return settleOnThrow(op, 'REM scan failed', async () => {
			// Create checkpoint
			const checkpointItems: CheckpointWorkItem[] = eligible.map((f, i) => ({
				id: `rem-${i}-${f.path}`,
				label: f.path,
				payload: { filePath: f.path },
			}));

			const checkpoint = await this.checkpointManager.create({
				module: 'rem',
				operationLabel: `REM scan: ${folderLabel || 'vault'}`,
				items: checkpointItems,
				metadata: {},
			});

			await this.checkpointManager.addDeferredTask(checkpoint.id, {
				id: generateId(),
				type: 'refresh-sidebar-view',
				data: {},
			});

			let created = 0;
			let laneSkipped = 0;
			let autoAcceptedCount = 0;
			const createdProposalIds: string[] = [];
			const cacheUses: CacheUse[] = [];

			try {
				for (let i = 0; i < eligible.length; i++) {
					if (op.cancelled) break;

					const file = eligible[i];
					op.progress(i + 1, eligible.length, `Scanning ${file.basename}`);

					const content = await runUnlessGone(this.plugin.app, file, () => this.plugin.app.vault.read(file));
					if (content === null) {
						await this.checkpointManager.completeItem(checkpoint.id, checkpointItems[i].id);
						continue;
					}
					const cacheUse: CacheUse = {};
					const allCandidates = await this.gatherCandidates(file, content, cacheUse);
					cacheUses.push(cacheUse);
					if (allCandidates === null) laneSkipped++;

					if (allCandidates && allCandidates.length > 0) {
						const proposal = this.buildProposal(file.path, allCandidates);
						await this.store.save(proposal);
						created++;
						createdProposalIds.push(proposal.id);
						if (await runUnlessGone(this.plugin.app, file, () => this.maybeAutoAccept(proposal, true))) autoAcceptedCount++;
					}

					await this.checkpointManager.completeItem(checkpoint.id, checkpointItems[i].id);
				}
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				op.error(`REM scan failed -- ${msg}`);
				await this.rejectProposalBatch(createdProposalIds);
				return 0;
			}

			if (op.cancelled) {
				await this.checkpointManager.discard(checkpoint.id);
				await this.rejectProposalBatch(createdProposalIds);
				op.finish('REM scan cancelled');
			} else {
				const tasks = await this.checkpointManager.complete(checkpoint.id);
				this.dispatchDeferredTasks(tasks);
				// Review action only when something was generated AND REM auto-accept
				// is off (#366) — the deep-dive rule, centralized.
				op.finish(
					withCacheReport(`REM scan complete -- ${created} note${created === 1 ? '' : 's'} with linkable mentions${laneSkipNote(laneSkipped)}`, cacheUses, 'note'),
					reviewAction({
						generated: created > 0,
						shouldAutoAccept: this.shouldAutoAccept,
						openProposalView: this.onOpenProposalView,
					})
				);
				if (autoAcceptedCount > 0) {
					this.notifications.info(
						`Auto-accepted REM links in ${autoAcceptedCount} note${autoAcceptedCount === 1 ? '' : 's'}`
					);
				}
			}

			return created;
		});
	}

	/**
	 * Resume a REM scan from a checkpoint.
	 */
	async resumeFromCheckpoint(checkpoint: import('../shared').Checkpoint): Promise<void> {
		const op = this.notifications.startOperation(
			'Resuming REM scan',
			'rem-resume', { kind: 'rem' }
		);
		return settleOnThrow(op, 'Resume failed', async () => {
			const createdProposalIds: string[] = [];
			const cacheUses: CacheUse[] = [];
			let laneSkipped = 0;
			let autoAcceptedCount = 0;

			try {
				for (let i = 0; i < checkpoint.remainingItems.length; i++) {
					if (op.cancelled) break;

					const item = checkpoint.remainingItems[i];
					op.progress(i + 1, checkpoint.remainingItems.length, 'Resuming');

					const filePath = item.payload.filePath as string;
					const file = this.plugin.app.vault.getAbstractFileByPath(filePath);

					if (!(file instanceof TFile)) {
						await this.checkpointManager.completeItem(checkpoint.id, item.id);
						continue;
					}

					// Re-check exclusions on resume (#307): a path may have been added
					// to the exclusion list after the checkpoint was created. Silent —
					// resume is a batch continuation, mirroring organize's resume.
					if (this.isExcluded(file)) {
						await this.checkpointManager.completeItem(checkpoint.id, item.id);
						continue;
					}

					const content = await runUnlessGone(this.plugin.app, file, () => this.plugin.app.vault.read(file));
					if (content === null) {
						await this.checkpointManager.completeItem(checkpoint.id, item.id);
						continue;
					}
					const cacheUse: CacheUse = {};
					const candidates = await this.gatherCandidates(file, content, cacheUse);
					cacheUses.push(cacheUse);
					if (candidates === null) laneSkipped++;

					if (candidates && candidates.length > 0) {
						const proposal = this.buildProposal(file.path, candidates);
						await this.store.save(proposal);
						createdProposalIds.push(proposal.id);
						if (await runUnlessGone(this.plugin.app, file, () => this.maybeAutoAccept(proposal, true))) autoAcceptedCount++;
					}

					await this.checkpointManager.completeItem(checkpoint.id, item.id);
				}
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				op.error(`Resume failed -- ${msg}`);
				await this.rejectProposalBatch(createdProposalIds);
				return;
			}

			if (op.cancelled) {
				await this.checkpointManager.discard(checkpoint.id);
				await this.rejectProposalBatch(createdProposalIds);
			} else {
				const tasks = await this.checkpointManager.complete(checkpoint.id);
				this.dispatchDeferredTasks(tasks);
				op.finish(
					withCacheReport(`Resumed -- generated ${createdProposalIds.length} proposals${laneSkipNote(laneSkipped)}`, cacheUses, 'note'),
					reviewAction({
						generated: createdProposalIds.length > 0,
						shouldAutoAccept: this.shouldAutoAccept,
						openProposalView: this.onOpenProposalView,
					})
				);
				if (autoAcceptedCount > 0) {
					this.notifications.info(
						`Auto-accepted REM links in ${autoAcceptedCount} note${autoAcceptedCount === 1 ? '' : 's'}`
					);
				}
			}

			await this.refreshView();
		});
	}

	/**
	 * Accept a REM proposal: apply selected links to the note.
	 *
	 * `options.silent` suppresses the success Notice and view refresh; used by
	 * batch auto-accept so callers emit one summary Notice and refresh once.
	 */
	async acceptProposal(
		id: string,
		acceptedMatchTexts: string[],
		options?: { silent?: boolean }
	): Promise<AcceptResult> {
		const proposal = await this.store.load(id);
		if (!proposal) return acceptNotApplied('skipped', PROPOSAL_NOT_FOUND);
		// Guard against double-acceptance (cascade safety): never rewrite the
		// note's body text twice for the same proposal.
		if (proposal.status !== 'pending') return acceptNotApplied('skipped', PROPOSAL_NOT_PENDING);

		const file = this.plugin.app.vault.getAbstractFileByPath(proposal.sourceNotePath);
		if (!(file instanceof TFile)) {
			this.notifications.info(SOURCE_NOTE_MISSING);
			return acceptNotApplied('failed', SOURCE_NOTE_MISSING);
		}

		const tFile = file;

		// Filter candidates to only accepted ones
		const accepted = proposal.candidates.filter(
			c => acceptedMatchTexts.includes(c.matchedText)
		);

		if (accepted.length === 0) {
			await this.store.updateStatus(id, 'rejected');
			await this.refreshView();
			return acceptNotApplied('skipped', 'No links selected; the proposal was rejected');
		}

		// Validate scan-time offsets against the FRESH content; capture it as the undo snapshot.
		let originalContent = '';
		let outcome: RemApplyResult = { content: '', applied: 0, dropped: 0, appliedCandidates: [] };
		await this.plugin.app.vault.process(tFile, (data) => {
			originalContent = data;
			outcome = this.applier.apply(data, accepted);
			return outcome.applied > 0 ? outcome.content : data;
		});
		const { applied, dropped, appliedCandidates } = outcome;

		if (applied === 0) {
			this.notifications.info('No links inserted: the note changed since the REM scan. Run REM on it again.');
			return acceptNotApplied('conflict', 'The note changed since the REM scan; run REM on it again');
		}

		const appliedTexts = [...new Set(appliedCandidates.map(c => c.matchedText))];
		const status = appliedCandidates.length === proposal.candidates.length
			? 'accepted' as const
			: 'partially-accepted' as const;
		await this.store.updateStatus(id, status, appliedTexts, originalContent);

		if (dropped > 0) {
			this.notifications.info(
				`Skipped ${dropped} link${dropped === 1 ? '' : 's'} whose text changed since the REM scan`
			);
		}

		if (!options?.silent) {
			this.notifications.success(
				`Inserted ${appliedCandidates.length} wikilink${appliedCandidates.length === 1 ? '' : 's'}`
			);
			await this.refreshView();
		}
		const partial = status === 'partially-accepted';
		const why = [
			accepted.length < proposal.candidates.length ? 'some links were not selected' : '',
			dropped > 0 ? `${dropped} link${dropped === 1 ? '' : 's'} no longer matched the note` : '',
		].filter(Boolean).join('; ');
		return acceptApplied([proposal.sourceNotePath], partial, partial && why ? why[0].toUpperCase() + why.slice(1) : undefined);
	}

	/**
	 * Auto-accept a freshly generated REM proposal in full (#228) — accepts
	 * every candidate match text as generated. Returns `true` when accepted.
	 *
	 * `batch` suppresses the per-proposal Notice (caller emits one summary).
	 */
	private async maybeAutoAccept(proposal: RemProposal, batch = false): Promise<boolean> {
		if (!this.shouldAutoAccept()) return false;
		const allMatchTexts = [...new Set(proposal.candidates.map(c => c.matchedText))];
		if (!acceptWrote(await this.acceptProposal(proposal.id, allMatchTexts, { silent: batch }))) return false;
		if (!batch) {
			this.notifications.info(`Auto-accepted REM links for ${proposal.sourceNotePath}`);
		}
		return true;
	}

	/**
	 * Reject a REM proposal.
	 */
	async rejectProposal(id: string): Promise<void> {
		await this.store.updateStatus(id, 'rejected');
		await this.refreshView();
	}

	/**
	 * Undo a previously accepted proposal by restoring the original content.
	 */
	async undoProposal(id: string): Promise<void> {
		const proposal = await this.store.load(id);
		if (!proposal || !proposal.originalContent) {
			this.notifications.info('Cannot undo — no original content snapshot');
			return;
		}
		// Capture the narrowed value: TS widens proposal.originalContent back to
		// `string | undefined` inside the process() closure.
		const originalContent = proposal.originalContent;

		const file = this.plugin.app.vault.getAbstractFileByPath(proposal.sourceNotePath);
		if (!(file instanceof TFile)) {
			this.notifications.info('Source note no longer exists');
			return;
		}

		const tFile = file;
		await this.plugin.app.vault.process(tFile, () => originalContent);

		// Reset proposal to pending
		await this.store.updateStatus(id, 'pending', undefined, undefined);
		this.notifications.success('Wikilinks reverted — proposal reset to pending');

		await this.refreshView();
	}

	/**
	 * Get all pending proposals (for unified view).
	 */
	async getPendingProposals(): Promise<RemProposal[]> {
		return this.store.loadPending();
	}

	/**
	 * Check if a file is excluded from REM scanning. Path exclusion is
	 * centralized (#307) under the `rem` feature; tag exclusion still reuses
	 * enrichment's `excludeTags` (REM has no exclude-tag setting of its own).
	 */
	private isExcluded(file: TFile): boolean {
		const settings = this.getSettings();
		return (
			isPathExcluded(file.path, 'rem', settings) ||
			matchesExcludeTag(file, settings.enrichment.excludeTags, this.plugin.app.metadataCache)
		);
	}

	private async refreshView(): Promise<void> {
		await this.onViewRefreshNeeded?.();
	}

	private dispatchDeferredTasks(tasks: DeferredTask[]): void {
		for (const task of tasks) {
			switch (task.type) {
				case 'refresh-sidebar-view':
					if (this.onViewRefreshNeeded) {
						fireAndForget(this.onViewRefreshNeeded(), 'Refresh proposal view', {
							background: true,
						});
					}
					break;
				default:
					console.warn(`[Synapse REM] Unknown deferred task type: ${task.type}`);
			}
		}
	}

	private async rejectProposalBatch(ids: string[]): Promise<void> {
		for (const id of ids) {
			await this.store.updateStatus(id, 'rejected');
		}
	}
}

// Settings section renderer (#243)
export { renderRemSettings } from './settings-section';
