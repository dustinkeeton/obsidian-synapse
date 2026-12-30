import { Plugin, TFile } from 'obsidian';
import { extractUrls, type ScanTarget, scanScopeLabel } from '../shared';
import { jobOpId, runUnlessGone } from '../shared';
import type { SourceContext } from '../shared';
import { SynapseSettings } from '../settings';
import { CommandRegistrar, isInFlow } from '../commands';
import {
	getMarkdownFiles,
	NotificationManager, sanitizeAIResponse, stripCodeFences, CheckpointManager,
	NoteOperationQueue, generateId, ConfirmModal, splitRawFrontmatter,
	fireAndForget, reviewAction, openScanFolderPicker, trackAiCache, withCacheReport,
	stripUnresolvedLinks, wikilinkTargets, settleOnThrow, combineAIOptions, findMatchingRule,
} from '../shared';
import { acceptApplied, acceptNotApplied, acceptWrote, PROPOSAL_NOT_FOUND, PROPOSAL_NOT_PENDING, SOURCE_NOTE_MISSING } from '../shared';
import type { AcceptResult, AIRequestOptions, CacheUse, Checkpoint, CheckpointWorkItem, DeferredTask, OperationHandle, ModuleDeps, FeatureModule } from '../shared';
import { PlaceholderDetector } from './detector';
import { ProposalStore } from './proposal-store';
import { ProposalGenerator, proposalContentKey } from './proposer';
import { DetectionResult, ElaborationOutcome, Proposal } from './types';
import type { ElaborationAcceptOptions, ElaborationJobOptions } from './types';

export type { DetectionReason, DetectionResult, ElaborationAcceptOptions, ElaborationJobOptions, ElaborationOutcome, Proposal } from './types';

export class ElaborationModule implements FeatureModule {
	private plugin: Plugin;
	private getSettings: () => SynapseSettings;
	private notifications: NotificationManager;
	private checkpointManager: CheckpointManager;
	private registrar: CommandRegistrar;
	private noteQueue: NoteOperationQueue;
	private detector: PlaceholderDetector;
	private proposer: ProposalGenerator;
	private store: ProposalStore;
	private scanInterval: number | null = null;
	private startupTimeout: number | null = null;

	/** Optional callback invoked after a proposal is accepted. Wired by main.ts for enrichment. */
	onProposalAccepted: ((filePath: string, ctx?: SourceContext) => void) | null = null;

	/** Optional callback to refresh the unified proposal view. Wired by main.ts. */
	onViewRefreshNeeded: (() => Promise<void>) | null = null;

	/** Optional callback to open the unified proposal view. Wired by main.ts (#340). */
	onOpenProposalView: (() => void) | null = null;

	/**
	 * Live accessor for the elaboration auto-accept flag (#228). Wired by
	 * main.ts to `() => this.settings.autoAccept.elaboration` so a settings
	 * change takes effect without a reload. Defaults to "never auto-accept".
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
		this.detector = new PlaceholderDetector(deps.plugin.app, deps.getSettings);
		this.proposer = new ProposalGenerator(deps.plugin.app, deps.getSettings, deps.notifications);
		this.store = new ProposalStore(deps.plugin.app, deps.getSettings);
	}

	async onload(): Promise<void> {
		await this.store.init();

		this.registrar.register('scan-vault', this.getSettings().elaboration.enabled, {
			callback: () => {
				openScanFolderPicker(this.plugin.app, (scope) => {
					fireAndForget(this.scanVault(scope), 'Scan folder for stub notes', { notifications: this.notifications });
				});
			},
		});

		this.registrar.register('scan-current-note', this.getSettings().elaboration.enabled, {
			editorCallback: async (_editor, ctx) => {
				if (ctx.file) {
					await this.scanNote(ctx.file);
				}
			},
		});

		this.registrar.register('clear-proposals', this.getSettings().elaboration.enabled, {
			callback: () => this.clearProposals(),
		});

		const settings = this.getSettings().elaboration;
		if (settings.scanOnStartup && isInFlow('scan-vault', 'startup')) {
			this.startupTimeout = window.setTimeout(() => {
				fireAndForget(this.scanVault(), 'Scan folder for stub notes', {
					notifications: this.notifications,
				});
			}, 5000);
		}

		if (settings.autoScanInterval > 0 && isInFlow('scan-vault', 'startup')) {
			this.scanInterval = window.setInterval(
				() => {
					fireAndForget(this.scanVault(), 'Scan folder for stub notes', {
						notifications: this.notifications,
					});
				},
				settings.autoScanInterval * 60 * 1000
			);
		}
	}

	onunload(): void {
		if (this.startupTimeout !== null) {
			window.clearTimeout(this.startupTimeout);
			this.startupTimeout = null;
		}
		if (this.scanInterval !== null) {
			window.clearInterval(this.scanInterval);
			this.scanInterval = null;
		}
	}

	/** Keeps proposals pointing at a renamed or moved note or folder (#654). */
	async followRename(oldPath: string, newPath: string): Promise<void> {
		if (await this.store.followRename(oldPath, newPath)) await this.refreshView();
	}

	/** Get all pending proposals (called by main.ts for the unified view). */
	async getPendingProposals(): Promise<Proposal[]> {
		return this.store.loadPending();
	}

	/**
	 * Idempotency guard shared by every generate+save site. Returns the
	 * precomputed content key to hand to the proposer, or a skip decision:
	 *
	 * - `duplicate`: a pending or accepted proposal with the same content key
	 *   already exists, so re-generating would be a no-op — and would waste an
	 *   AI call. A `rejected` proposal with the same key does NOT block: the user
	 *   already declined that exact suggestion, so a fresh attempt is allowed.
	 * - `cap`: the note already has `maxProposalsPerNote` pending proposals, so
	 *   stop adding more until some are reviewed.
	 *
	 * The note body is read via `cachedRead` (already warm from detection), so
	 * the key matches what `proposer.generate` would compute for the same inputs.
	 */
	private async guardProposal(
		detection: DetectionResult
	): Promise<{ skip: false; key?: string } | { skip: true; reason: 'duplicate' | 'cap' }> {
		const file = this.plugin.app.vault.getAbstractFileByPath(detection.notePath);
		// Missing/non-file: defer to proposer.generate, which surfaces the error
		// exactly as it did before this guard existed.
		if (!(file instanceof TFile)) return { skip: false };

		const content = await this.plugin.app.vault.cachedRead(file);
		const key = proposalContentKey(
			detection.notePath,
			content,
			detection.reasons,
			this.getSettings()
		);
		const existing = await this.store.loadForNote(detection.notePath);

		if (existing.some(p => p.contentKey === key && (p.status === 'pending' || p.status === 'accepted'))) {
			return { skip: true, reason: 'duplicate' };
		}
		if (
			existing.filter(p => p.status === 'pending').length >=
			this.getSettings().elaboration.proposal.maxProposalsPerNote
		) {
			return { skip: true, reason: 'cap' };
		}
		return { skip: false, key };
	}

	/** One note's generate + save + auto-accept; runs holding the note's queue slot (#483). */
	private async generateForBatch(
		detection: DetectionResult
	): Promise<{ proposal: Proposal | null; autoAccepted: boolean; cacheUse: CacheUse }> {
		const cacheUse: CacheUse = {};
		const guard = await this.guardProposal(detection);
		if (guard.skip) return { proposal: null, autoAccepted: false, cacheUse };

		const generated = await this.proposer.generate(detection, guard.key, trackAiCache(cacheUse));
		if (!generated) return { proposal: null, autoAccepted: false, cacheUse };

		const proposal = await this.store.saveNew(generated);
		return { proposal, autoAccepted: await this.maybeAutoAccept(proposal, true), cacheUse };
	}

	/**
	 * Resume elaboration from a checkpoint (C1).
	 * Re-generates proposals for the remaining detected files.
	 */
	async resumeFromCheckpoint(checkpoint: Checkpoint): Promise<void> {
		const genOp = this.notifications.startOperation(
			'Resuming elaboration',
			'vault-generate-resume', { kind: 'elaboration' }
		);
		return settleOnThrow(genOp, 'Resume failed', async () => {
			const createdProposalIds: string[] = [];
			const cacheUses: CacheUse[] = [];
			let proposalCount = 0;
			let autoAcceptedCount = 0;

			try {
				for (let i = 0; i < checkpoint.remainingItems.length; i++) {
					if (genOp.cancelled) break;

					const item = checkpoint.remainingItems[i];
					const notePath = item.payload.notePath as string;

					genOp.progress(i + 1, checkpoint.remainingItems.length, 'Resuming elaboration');

					const file = this.plugin.app.vault.getAbstractFileByPath(notePath);
					if (!(file instanceof TFile)) continue;

					const result = await runUnlessGone(this.plugin.app, file, () => this.detector.detect(file));
					if (!result) continue;

					const outcome = await runUnlessGone(this.plugin.app, file, () => this.noteQueue.run(
						result.notePath,
						() => this.generateForBatch(result)
					));
					if (outcome?.proposal) {
						createdProposalIds.push(outcome.proposal.id);
						cacheUses.push(outcome.cacheUse);
						proposalCount++;
						if (outcome.autoAccepted) autoAcceptedCount++;
					}

					await this.checkpointManager.completeItem(checkpoint.id, item.id);
				}
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				genOp.error(`Resume failed -- ${msg}`);
				await this.rejectProposalBatch(createdProposalIds);
				await this.refreshView();
				return;
			}

			if (genOp.cancelled) {
				await this.checkpointManager.discard(checkpoint.id);
				await this.rejectProposalBatch(createdProposalIds);
				await this.refreshView();
				return;
			}

			const tasks = await this.checkpointManager.complete(checkpoint.id);
			this.dispatchDeferredTasks(tasks);
			genOp.finish(
				withCacheReport(`Resumed -- generated ${proposalCount} proposal${proposalCount === 1 ? '' : 's'}`, cacheUses, 'proposal'),
				reviewAction({
					generated: proposalCount > 0,
					shouldAutoAccept: this.shouldAutoAccept,
					openProposalView: this.onOpenProposalView,
				})
			);
			if (autoAcceptedCount > 0) {
				this.notifications.info(
					`Auto-accepted ${autoAcceptedCount} elaboration proposal${autoAcceptedCount === 1 ? '' : 's'}`
				);
			}
			await this.refreshView();
		});
	}

	/**
	 * Two-phase vault scan:
	 * 1. Lightweight detection pass -- identifies stub notes (no API calls)
	 * 2. Confirmation snackbar -- user decides whether to generate proposals
	 * 3. Heavy proposal generation with cancellation support
	 */
	async scanVault(target?: ScanTarget, skipConfirmation = false, onlyFile?: TFile): Promise<number> {
		const folderLabel = scanScopeLabel(target);
		// --- Phase 1: Detection (lightweight, local-only) ---
		const scopeLabel = folderLabel ? `Scanning ${folderLabel}` : 'Scanning vault';
		const scanOp = this.notifications.startOperation(scopeLabel, jobOpId('vault-scan', target), { kind: 'elaboration', target: folderLabel ?? 'Whole vault' });
		let files = getMarkdownFiles(this.plugin.app, target);
		// Per-file scoping (#111): narrow to the single requested note.
		if (onlyFile) files = files.filter(f => f.path === onlyFile.path);
		const detected: DetectionResult[] = [];

		try {
			for (let i = 0; i < files.length; i++) {
				scanOp.progress(i + 1, files.length, scopeLabel);
				const result = await this.detector.detect(files[i]);
				if (result) {
					detected.push(result);
				}
			}
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			scanOp.error(`Vault scan failed -- ${msg}`);
			return 0;
		}

		scanOp.finish(`Found ${detected.length} stub notes`);

		if (detected.length === 0) {
			return 0;
		}

		// --- Phase 2: Confirmation (skipped when called from Fire Synapse) ---
		if (!skipConfirmation) {
			const proceed = await this.notifications.confirm(
				`Found ${detected.length} stub note${detected.length === 1 ? '' : 's'}. Generate proposals?`,
				{ proceedLabel: 'Generate', cancelLabel: 'Skip' }
			);

			if (!proceed) {
				this.notifications.info('Scan skipped');
				return 0;
			}
		}

		// --- Phase 3: Proposal generation (heavy, cancellable, checkpointed) ---
		const genOp = this.notifications.startOperation(
			'Generating proposals',
			jobOpId('vault-generate', target), { kind: 'elaboration', target: folderLabel ?? 'Whole vault' }
		);
		return settleOnThrow(genOp, 'Proposal generation failed', async () => {
			const createdProposalIds: string[] = [];
			const cacheUses: CacheUse[] = [];
			let proposalCount = 0;
			let autoAcceptedCount = 0;

			// Create checkpoint for resumability
			const checkpointItems: CheckpointWorkItem[] = detected.map((d, i) => ({
				id: `elab-${i}-${d.notePath}`,
				label: d.notePath,
				payload: { notePath: d.notePath },
			}));
			const checkpoint = await this.checkpointManager.create({
				module: 'elaboration',
				operationLabel: `Elaboration: vault scan${folderLabel ? ` (${folderLabel})` : ''}`,
				items: checkpointItems,
			});

			// Register deferred task for sidebar refresh (I1)
			await this.checkpointManager.addDeferredTask(checkpoint.id, {
				id: generateId(),
				type: 'refresh-sidebar-view',
				data: {},
			});

			try {
				for (let i = 0; i < detected.length; i++) {
					if (genOp.cancelled) break;

					genOp.progress(i + 1, detected.length, 'Generating proposals');

					const outcome = await runUnlessGone(this.plugin.app, { path: detected[i].notePath }, () => this.noteQueue.run(
						detected[i].notePath,
						() => this.generateForBatch(detected[i])
					));
					if (outcome?.proposal) {
						createdProposalIds.push(outcome.proposal.id);
						cacheUses.push(outcome.cacheUse);
						proposalCount++;
						if (outcome.autoAccepted) autoAcceptedCount++;
					}

					// Save checkpoint progress
					await this.checkpointManager.completeItem(
						checkpoint.id,
						checkpointItems[i].id
					);
				}
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				genOp.error(`Proposal generation failed -- ${msg}`);
				// Auto-reject proposals created before the error
				await this.rejectProposalBatch(createdProposalIds);
				await this.refreshView();
				return 0;
			}

			if (genOp.cancelled) {
				// Discard checkpoint on user cancellation (C3)
				await this.checkpointManager.discard(checkpoint.id);
				// Auto-reject all proposals created during this cancelled run
				await this.rejectProposalBatch(createdProposalIds);
				await this.refreshView();
				return 0;
			}

			// Mark checkpoint completed and dispatch deferred tasks (I1)
			const tasks = await this.checkpointManager.complete(checkpoint.id);
			this.dispatchDeferredTasks(tasks);
			// Review action only when something was generated AND elaboration
			// auto-accept is off (#366) — the deep-dive rule, centralized.
			genOp.finish(
				withCacheReport(`Generated ${proposalCount} proposal${proposalCount === 1 ? '' : 's'}`, cacheUses, 'proposal'),
				reviewAction({
					generated: proposalCount > 0,
					shouldAutoAccept: this.shouldAutoAccept,
					openProposalView: this.onOpenProposalView,
				})
			);
			if (autoAcceptedCount > 0) {
				this.notifications.info(
					`Auto-accepted ${autoAcceptedCount} elaboration proposal${autoAcceptedCount === 1 ? '' : 's'}`
				);
			}
			await this.refreshView();
			return proposalCount;
		});
	}

	/** Elaborate one note; `userInvoked` bypasses the stub gate. The outcome mirrors the operation toast. */
	async scanNote(file: TFile, userInvoked = true, job: ElaborationJobOptions = {}): Promise<ElaborationOutcome> {
		const op = this.notifications.startOperation(
			`Scanning ${file.basename}`,
			jobOpId(`scan-${file.path}`, job), { kind: 'elaboration', target: file.path }
		);
		return settleOnThrow(op, 'Elaboration failed', () => this.noteQueue.run(
			file.path,
			() => this.generateForNote(file, userInvoked, op, job.ai),
			{ onWait: () => op.update(`Waiting for another Synapse operation on ${file.basename}`) }
		));
	}

	/** Detect + generate + save + auto-accept, already holding the note's queue slot (#483). */
	private async generateForNote(
		file: TFile,
		userInvoked: boolean,
		op: OperationHandle,
		ai?: AIRequestOptions
	): Promise<ElaborationOutcome> {
		const cacheUse: CacheUse = {};
		const done = (ok: boolean, message: string, extra: Partial<ElaborationOutcome> = {}): ElaborationOutcome =>
			({ status: ok ? 'completed' : 'failed', message, proposalIds: [], writtenPaths: [], cacheUse, ...extra });
		try {
			// An excluded note never reaches a model, even when invoked directly or through the API (#307).
			if (this.detector.isExcluded(file)) {
				const rule = findMatchingRule(file.path, 'elaboration', this.getSettings());
				const message = rule
					? `Skipped — "${file.path}" is excluded by rule "${rule.pattern}"`
					: 'Note is excluded from elaboration (excluded tag)';
				op.finish(message);
				return done(false, message);
			}
			const detectorResult = await this.detector.detect(file);

			// When user explicitly invoked elaboration, bypass the stub gate:
			// use detector results as hints if available, otherwise create a
			// synthetic detection result so the proposer always runs.
			let result: DetectionResult | null = detectorResult;
			if (!result && userInvoked) {
				result = { notePath: file.path, reasons: [{ type: 'user-requested' }] };
			}

			if (result) {
				op.update(`Generating proposal for ${file.basename}`);

				const guard = await this.guardProposal(result);
				if (guard.skip) {
					// Nothing new to propose: either this exact note state was
					// already proposed/accepted, or the per-note pending cap is
					// reached. Finish honestly without spending an AI call.
					const message = guard.reason === 'cap'
						? 'No new proposal -- this note already has the maximum pending proposals'
						: 'No new proposal -- this note is unchanged since its last elaboration';
					op.finish(message);
					return done(true, message);
				}

				const generated = await this.proposer.generate(result, guard.key, combineAIOptions(trackAiCache(cacheUse), ai));
				if (!generated) {
					// generate() returns null after it has already notified why
					// (unreadable links or an empty AI rewrite).
					op.finish('No proposal created');
					return done(false, 'No proposal created');
				}
				const proposal = await this.store.saveNew(generated);
				// Review action only when the proposal stays pending — auto-accept
				// (applied right after) leaves nothing to review (#366).
				const message = withCacheReport('Proposal generated', [cacheUse]);
				op.finish(
					message,
					reviewAction({
						generated: true,
						shouldAutoAccept: this.shouldAutoAccept,
						openProposalView: this.onOpenProposalView,
					})
				);
				const applied = await this.maybeAutoAccept(proposal);
				await this.refreshView();
				return done(true, message, { proposalIds: [proposal.id], writtenPaths: applied ? [file.path] : [] });
			}
			op.finish('Note does not appear to be a stub');
			return done(true, 'Note does not appear to be a stub');
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			op.error(`Note scan failed -- ${msg}`);
			return done(false, `Note scan failed -- ${msg}`);
		}
	}

	/**
	 * Accept a proposal, replacing the note body with the rewritten body
	 * (edited content from the review panel wins over the stored one).
	 *
	 * `options.silent` suppresses the per-proposal success Notice and the view
	 * refresh; used by batch auto-accept so callers can emit a single summary
	 * Notice and refresh once. It also turns the stale-body guard into a skip
	 * instead of a confirm modal. `options.onStale` overrides that guard:
	 * `confirm` asks (the default), `skip` leaves the proposal pending, `replace`
	 * overwrites the edited note. A stale-body skip is a `conflict`, a declined confirm `skipped`.
	 */
	async acceptProposal(
		id: string,
		editedContent?: string,
		options?: ElaborationAcceptOptions
	): Promise<AcceptResult> {
		const proposal = await this.store.load(id);
		if (!proposal) return acceptNotApplied('skipped', PROPOSAL_NOT_FOUND);
		return this.noteQueue.run(
			proposal.sourceNotePath,
			() => this.applyProposal(id, editedContent, options)
		);
	}

	/**
	 * Queue-free core of acceptProposal; runs holding the note's queue slot (#483).
	 * A stale-body skip or a declined confirm leaves the proposal pending.
	 */
	private async applyProposal(
		id: string,
		editedContent?: string,
		options?: ElaborationAcceptOptions
	): Promise<AcceptResult> {
		const proposal = await this.store.load(id);
		if (!proposal) return acceptNotApplied('skipped', PROPOSAL_NOT_FOUND);
		// Guard against double-acceptance (cascade safety): a proposal that is
		// no longer pending has already been applied — never apply it twice.
		if (proposal.status !== 'pending') return acceptNotApplied('skipped', PROPOSAL_NOT_PENDING);

		const file = this.plugin.app.vault.getAbstractFileByPath(proposal.sourceNotePath);
		if (!(file instanceof TFile)) {
			if (!options?.silent) this.notifications.info(SOURCE_NOTE_MISSING);
			await this.store.updateStatus(id, 'rejected');
			await this.refreshView();
			return acceptNotApplied('failed', SOURCE_NOTE_MISSING);
		}

		// Stale-body guard: accept overwrites, so never clobber edits made after generation.
		const current = await this.plugin.app.vault.read(file);
		const onStale = options?.onStale ?? (options?.silent ? 'skip' : 'confirm');
		if (current !== proposal.originalContent && onStale !== 'replace') {
			if (onStale === 'skip') return acceptNotApplied('conflict', 'The note changed since the proposal was generated');
			const confirmed = await new ConfirmModal(this.plugin.app, {
				title: 'Note changed since this proposal was generated',
				message: `"${file.basename}" was edited after this elaboration was proposed. Accepting replaces the note's current content with the proposed rewrite.`,
				confirmLabel: 'Replace',
			}).openAndConfirm();
			if (!confirmed) return acceptNotApplied('skipped', 'Cancelled: the note changed since the proposal was generated');
		}

		const rewritten = sanitizeRewrittenBody(editedContent ?? proposal.proposedAdditions);
		// Links the user typed into the review edit are theirs, not the model's.
		const generated = wikilinkTargets(proposal.proposedAdditions);
		const userLinks = editedContent === undefined
			? []
			: [...wikilinkTargets(editedContent)].filter((t) => !generated.has(t));
		let body = '';
		await this.plugin.app.vault.process(file, (data) => {
			body = data;
			const { raw } = splitRawFrontmatter(data);
			const frontmatter = raw && !raw.endsWith('\n') ? raw + '\n' : raw;
			const keep = [...wikilinkTargets(data), ...userLinks];
			return frontmatter + stripUnresolvedLinks(rewritten, this.plugin.app.metadataCache, file.path, { keep });
		});

		await this.store.updateStatus(id, 'accepted');
		if (!options?.silent) {
			this.notifications.success('Proposal accepted');
			await this.refreshView();
		}
		this.onProposalAccepted?.(file.path, { sourceUrls: extractUrls(body), producedRegion: { kind: 'whole-note' } });
		return acceptApplied([file.path]);
	}

	/**
	 * Auto-accept a freshly generated proposal as the unedited draft (#228),
	 * if the elaboration auto-accept flag is on. Returns `true` only when the
	 * note was actually rewritten (a stale-body skip returns `false`).
	 *
	 * `batch` suppresses the per-proposal Notice (the caller emits one summary
	 * Notice). Single-note callers get one Notice per auto-accept.
	 */
	private async maybeAutoAccept(proposal: Proposal, batch = false): Promise<boolean> {
		if (!this.shouldAutoAccept()) return false;
		// Callers already hold the note's queue slot (#483), so apply directly.
		const applied = acceptWrote(await this.applyProposal(proposal.id, proposal.proposedAdditions, { silent: batch }));
		if (applied && !batch) {
			this.notifications.info(`Auto-accepted elaboration for ${proposal.sourceNotePath}`);
		}
		return applied;
	}

	async rejectProposal(id: string): Promise<void> {
		await this.store.updateStatus(id, 'rejected');
		this.notifications.info('Proposal rejected');
		await this.refreshView();
	}

	private async clearProposals(): Promise<void> {
		const pending = await this.store.loadPending();
		for (const p of pending) {
			await this.store.delete(p.id);
		}
		this.notifications.info(`Cleared ${pending.length} proposals`);
		await this.refreshView();
	}

	/** Reject a batch of proposals by id (used on cancellation/error) */
	private async rejectProposalBatch(ids: string[]): Promise<void> {
		for (const id of ids) {
			await this.store.updateStatus(id, 'rejected');
		}
		if (ids.length > 0) {
			this.notifications.info(`Auto-rejected ${ids.length} proposal${ids.length === 1 ? '' : 's'}`);
		}
	}

	private async refreshView(): Promise<void> {
		await this.onViewRefreshNeeded?.();
	}

	/** Dispatch deferred tasks (I1). */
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
					console.warn(`[Synapse] Unknown deferred task type: ${task.type}`);
			}
		}
	}
}

/** Sanitized body ending in exactly one newline; a model-echoed frontmatter block is dropped since the note's own is authoritative. */
function sanitizeRewrittenBody(text: string): string {
	const sanitized = stripCodeFences(sanitizeAIResponse(text));
	return splitRawFrontmatter(sanitized).body.trimEnd() + '\n';
}

// Settings section renderer (#243)
export { renderElaborationSettings } from './settings-section';
