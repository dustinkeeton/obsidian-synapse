import { Plugin, TFile, normalizePath } from 'obsidian';
import { SynapseSettings } from '../settings';
import { CommandRegistrar } from '../commands';
import {
	getMarkdownFiles, NotificationManager, ensureFolder,
	writeNote, generateOrganizeSummary, CheckpointManager, NoteOperationQueue, generateId, fireAndForget,
	isPathExcluded, matchesExcludeTag, findMatchingRule, reviewAction, openScanFolderPicker,
	trackAiCache, withCacheReport, ConfirmModal, sleep,
	scanScopeLabel, type ScanTarget, settleOnThrow, assertVaultRelativePath,
} from '../shared';
import { jobOpId } from '../shared';
import { acceptApplied, acceptNotApplied, acceptWrote, PROPOSAL_NOT_FOUND, PROPOSAL_NOT_PENDING, SOURCE_NOTE_MISSING } from '../shared';
import type { AcceptResult, CacheUse, Checkpoint, CheckpointWorkItem, DecisionRequestOptions, DeferredTask, ModuleDeps, FeatureModule, OperationHandle } from '../shared';
import type { MoveRecord } from '../shared';
import { describeRun, emptyTally, tallyResult } from './run-summary';
import type { RunTally } from './run-summary';
import { ContentAnalyzer } from './content-analyzer';
import { DirectoryMatcher } from './directory-matcher';
import { PlacementDecider } from './placement-decider';
import { canonicalKey, isFuzzyMatch } from './folder-normalize';
import { isIntakeOwnedFolder } from './intake-folders';
import { OrganizeStore } from './organize-store';
import { buildUndoSummaryPath, generateUndoSummary, selectLastRun } from './undo-run';
import type { SkippedRevert } from './undo-run';
import { ContentAnalysis, OrganizeAction, OrganizeProposal, OrganizeResult, OrganizeSnapshot } from './types';

export type {
	OrganizeProposal,
	OrganizeProposalKind,
	OrganizeSnapshot,
	OrganizeResult,
	ContentAnalysis,
	DirectoryScore,
	NoteTopic,
	OrganizeAction,
	OrganizeProposalStatus,
	Placement,
	PlacementKind,
	ExistingPlacement,
	NewDirectoryPlacement,
	KeepPlacement,
	UndecidedPlacement,
} from './types';
/** Score floor for `suggestDirectory`; below it the caller keeps its own default placement. */
const SUGGEST_DIRECTORY_MIN_SCORE = 0.6;

export class OrganizeModule implements FeatureModule {
	onViewRefreshNeeded: (() => Promise<void>) | null = null;

	/** Optional callback to open the unified proposal view. Wired by main.ts (#340). */
	onOpenProposalView: (() => void) | null = null;

	private plugin: Plugin;
	private getSettings: () => SynapseSettings;
	private notifications: NotificationManager;
	private checkpointManager: CheckpointManager;
	private registrar: CommandRegistrar;
	private noteQueue: NoteOperationQueue;
	private analyzer: ContentAnalyzer;
	private matcher: DirectoryMatcher;
	private store: OrganizeStore;
	/** Proposals whose own move is in progress; followRename leaves them alone. */
	private readonly accepting = new Set<string>();
	private renames: Promise<void> = Promise.resolve();

	/**
	 * Live accessor for the organize auto-accept flag (#228). Wired by main.ts
	 * to `() => this.settings.autoAccept.organize`. Defaults to "never
	 * auto-accept". NOTE: organize auto-accept MOVES the note on the filesystem.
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
		this.analyzer = new ContentAnalyzer(deps.plugin.app, deps.getSettings, new PlacementDecider(deps.plugin.app, deps.getSettings));
		this.matcher = new DirectoryMatcher(deps.plugin.app, (dir) => isIntakeOwnedFolder(dir, deps.getSettings().intake));
		this.store = new OrganizeStore(deps.plugin.app, deps.getSettings);
	}

	/** Best existing folder for free text — a System 1 majority placement, else topic match — or null when nothing clears the score floor; wired into deep-dive by the module registry. */
	async suggestDirectory(text: string, aiOpts?: DecisionRequestOptions): Promise<string | null> {
		const { topics, placement } = await this.analyzer.resolvePlacement(text, [], '', aiOpts);
		if (placement?.kind === 'existing') return placement.directoryPath;
		if (topics.length === 0) return null;
		const scores = this.matcher.scoreDirectories({ notePath: '', topics, tags: [], links: [] });
		return scores.length > 0 && scores[0].score >= SUGGEST_DIRECTORY_MIN_SCORE ? scores[0].directoryPath : null;
	}

	async onload(): Promise<void> {
		await this.store.init();

		this.plugin.registerEvent(this.plugin.app.vault.on('rename', (file, oldPath) => {
			fireAndForget(this.followRename(oldPath, file.path), 'Follow a renamed note with an organize proposal');
		}));

		this.registrar.register('organize-current-note', this.getSettings().organize.enabled, {
			editorCallback: async (_editor, ctx) => {
				if (ctx.file) {
					await this.organizeNote(ctx.file);
				}
			},
		});

		this.registrar.register('scan-directory-organize', this.getSettings().organize.enabled, {
			callback: () => {
				openScanFolderPicker(this.plugin.app, (scope) => {
					fireAndForget(this.scanDirectory(scope), 'Scan folder for organization', { notifications: this.notifications });
				});
			},
		});

		this.registrar.register('undo-organize', this.getSettings().organize.enabled, {
			editorCallback: async (_editor, ctx) => {
				if (ctx.file) {
					await this.undoOrganize(ctx.file);
				}
			},
		});

		this.registrar.register('undo-organize-run', this.getSettings().organize.enabled, {
			callback: () => {
				fireAndForget(this.undoOrganizeRun(), 'Undo last organize run', { notifications: this.notifications });
			},
		});
	}

	onunload(): void {}

	/** Keeps pending proposals pointing at a renamed or moved note or folder (#654). Renames apply one at a time. */
	followRename(oldPath: string, newPath: string): Promise<void> {
		// Copied now: an accept can finish before this rename's turn comes.
		const accepting = new Set(this.accepting);
		const next = this.renames.then(async () => {
			const changed = await this.store.followRename(normalizePath(oldPath), normalizePath(newPath), accepting);
			if (changed) await this.onViewRefreshNeeded?.();
		});
		this.renames = next.catch(() => undefined);
		return next;
	}

	/** Get all pending proposals (for potential future unified view integration). */
	async getPendingProposals(): Promise<OrganizeProposal[]> {
		return this.store.loadPendingProposals();
	}

	/**
	 * Resume organize from a checkpoint (C1).
	 * Re-organizes the remaining files from the checkpoint.
	 */
	async resumeFromCheckpoint(checkpoint: Checkpoint): Promise<void> {
		const genOp = this.notifications.startOperation(
			'Resuming organization',
			'organize-resume', { kind: 'organize' }
		);
		return settleOnThrow(genOp, 'Resume failed', async () => {
			const tally = emptyTally();
			const cacheUses: CacheUse[] = [];
			// Coalesce new-directory proposals within this resumed run (#172).
			const batchProposedDirs = new Map<string, string>();

			try {
				for (let i = 0; i < checkpoint.remainingItems.length; i++) {
					if (genOp.cancelled) break;

					const item = checkpoint.remainingItems[i];
					const filePath = item.payload.filePath as string;

					genOp.progress(i + 1, checkpoint.remainingItems.length, 'Resuming organization');

					const file = this.plugin.app.vault.getAbstractFileByPath(filePath);
					if (!(file instanceof TFile)) continue;
					if (this.isExcluded(file)) continue;

					try {
						const originalPath = file.path;
						const cacheUse: CacheUse = {};
						const result = await this.noteQueue.run(
							file.path,
							() => this.organizeFile(file, checkpoint.id, true, batchProposedDirs, cacheUse)
						);
						cacheUses.push(cacheUse);
						tallyResult(tally, result, originalPath);
					} catch (error) {
						tally.errors++;
						const msg = error instanceof Error ? error.message : String(error);
						console.warn(`[Synapse] Failed to organize ${file.path}: ${msg}`);
					}

					await this.checkpointManager.completeItem(checkpoint.id, item.id);
				}
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				genOp.error(`Resume failed -- ${msg}`);
				return;
			}

			if (genOp.cancelled) {
				await this.checkpointManager.discard(checkpoint.id);
				return;
			}

			const tasks = await this.checkpointManager.complete(checkpoint.id);
			this.dispatchDeferredTasks(tasks);

			await this.reportRun(genOp, tally, cacheUses, 'Resumed -- ');
		});
	}

	/** Finish notice, auto-accept summary note, and view refresh shared by scan and resume. */
	private async reportRun(genOp: OperationHandle, tally: RunTally, cacheUses: CacheUse[], prefix = ''): Promise<void> {
		// Review action only when a proposal stays pending, i.e. organize auto-accept is off (#366).
		genOp.finish(
			withCacheReport(`${prefix}${describeRun(tally)}`, cacheUses, 'note'),
			reviewAction({
				generated: tally.proposals > 0,
				shouldAutoAccept: this.shouldAutoAccept,
				openProposalView: this.onOpenProposalView,
			})
		);

		if (tally.moveRecords.length > 0) {
			const summaryPath = await this.writeOrganizeSummary(tally.moveRecords);
			if (summaryPath) {
				this.notifications.info(`Organize summary saved to ${summaryPath}`);
			}
		}

		if (tally.autoAccepted > 0) {
			this.notifications.info(
				`Auto-accepted ${tally.autoAccepted} organize proposal${tally.autoAccepted === 1 ? '' : 's'} (notes moved)`
			);
		}

		if (tally.proposals > 0) {
			await this.onViewRefreshNeeded?.();
		}
	}

	/**
	 * Organize a single note. Analyzes content, determines the best directory,
	 * and proposes the relocation (moved at once only under organize auto-accept).
	 */
	async organizeNote(file: TFile): Promise<OrganizeResult | null> {
		if (this.isExcluded(file)) {
			const rule = findMatchingRule(file.path, 'organize', this.getSettings());
			this.notifications.info(
				rule
					? `Skipped — "${file.path}" is excluded by rule "${rule.pattern}"`
					: 'Note is excluded from organize (excluded tag)'
			);
			return null;
		}

		const op = this.notifications.startOperation(
			`Organizing ${file.basename}`,
			`organize-${file.path}`, { kind: 'organize', target: file.path }
		);

		const cacheUse: CacheUse = {};
		try {
			const result = await this.noteQueue.run(
				file.path,
				() => this.organizeFile(file, generateId(), false, undefined, cacheUse),
				{ onWait: () => op.update(`Waiting for another Synapse operation on ${file.basename}`) }
			);

			if (!result) {
				op.finish(withCacheReport('No organization needed', [cacheUse]));
				return null;
			}

			if (result.autoAccepted) {
				op.finish(withCacheReport(`Moved to ${result.action.targetDirectory}`, [cacheUse]));
			} else if (result.proposalCreated) {
				// Review action only when the proposal stays pending — organize
				// auto-accept moves the note, leaving nothing to review (#366).
				op.finish(
					withCacheReport(
						result.action.type === 'move' ? `Proposed move to ${result.action.targetDirectory}` : 'Proposal created for new directory',
						[cacheUse]
					),
					reviewAction({
						generated: true,
						shouldAutoAccept: this.shouldAutoAccept,
						openProposalView: this.onOpenProposalView,
					})
				);
			} else {
				op.finish(withCacheReport('Note is already well-placed', [cacheUse]));
			}

			return result;
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			op.error(`Organization failed -- ${msg}`);
			return null;
		}
	}

	/**
	 * Scan a directory for notes to organize.
	 *
	 * Three-phase flow:
	 * 1. Collect eligible files
	 * 2. User confirmation
	 * 3. Analyze and organize each file (cancellable)
	 */
	async scanDirectory(target?: ScanTarget, skipConfirmation = false, onlyFile?: TFile): Promise<number> {
		const folderLabel = scanScopeLabel(target);
		// Phase 1: Collect eligible files
		const scopeLabel = folderLabel ? `Scanning ${folderLabel}` : 'Scanning vault';
		const scanOp = this.notifications.startOperation(
			`${scopeLabel} for organization`,
			jobOpId('organize-scan', target), { kind: 'organize', target: folderLabel ?? 'Whole vault' }
		);

		let allFiles = getMarkdownFiles(this.plugin.app, target);
		// Per-file scoping (#111): narrow to the single requested note.
		if (onlyFile) allFiles = allFiles.filter(f => f.path === onlyFile.path);
		const eligible: TFile[] = [];

		try {
			for (let i = 0; i < allFiles.length; i++) {
				scanOp.progress(i + 1, allFiles.length, scopeLabel);
				if (!this.isExcluded(allFiles[i])) {
					eligible.push(allFiles[i]);
				}
			}
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			scanOp.error(`Scan failed -- ${msg}`);
			return 0;
		}

		scanOp.finish(`Found ${eligible.length} notes`);

		if (eligible.length === 0) {
			return 0;
		}

		// Phase 2: User confirmation (skipped when called from Fire Synapse)
		if (!skipConfirmation) {
			const proceed = await this.notifications.confirm(
				`Found ${eligible.length} note${eligible.length === 1 ? '' : 's'} to analyze. Organize?`,
				{ proceedLabel: 'Organize', cancelLabel: 'Skip' }
			);

			if (!proceed) {
				this.notifications.info('Organization scan skipped');
				return 0;
			}
		}

		// Phase 3: Analyze and organize (checkpointed)
		const genOp = this.notifications.startOperation(
			'Organizing notes',
			jobOpId('organize-generate', target), { kind: 'organize', target: folderLabel ?? 'Whole vault' }
		);
		return settleOnThrow(genOp, 'Organization failed', async () => {
			const tally = emptyTally();
			const cacheUses: CacheUse[] = [];
			// Coalesce new-directory proposals within this scan so variants like
			// "model"/"models" resolve to a single folder (#172). Maps a canonical
			// key to the representative directory chosen for it.
			const batchProposedDirs = new Map<string, string>();

			// Create checkpoint for resumability
			const checkpointItems: CheckpointWorkItem[] = eligible.map((f, i) => ({
				id: `org-${i}-${f.path}`,
				label: f.path,
				payload: { filePath: f.path },
			}));
			const checkpoint = await this.checkpointManager.create({
				module: 'organize',
				operationLabel: `Organize: directory scan${folderLabel ? ` (${folderLabel})` : ''}`,
				items: checkpointItems,
			});

			// Register deferred task for sidebar refresh (I1)
			await this.checkpointManager.addDeferredTask(checkpoint.id, {
				id: generateId(),
				type: 'refresh-sidebar-view',
				data: {},
			});

			for (let i = 0; i < eligible.length; i++) {
				if (genOp.cancelled) break;

				genOp.progress(i + 1, eligible.length, 'Organizing notes');
				try {
					const originalPath = eligible[i].path;
					const cacheUse: CacheUse = {};
					const result = await this.noteQueue.run(
						eligible[i].path,
						() => this.organizeFile(eligible[i], checkpoint.id, true, batchProposedDirs, cacheUse)
					);
					cacheUses.push(cacheUse);
					tallyResult(tally, result, originalPath);
				} catch (error) {
					tally.errors++;
					const msg = error instanceof Error ? error.message : String(error);
					console.warn(`[Synapse] Failed to organize ${eligible[i].path}: ${msg}`);
				}

				// Save checkpoint progress
				await this.checkpointManager.completeItem(
					checkpoint.id,
					checkpointItems[i].id
				);
			}

			if (genOp.cancelled) {
				// Discard checkpoint on user cancellation (C3)
				await this.checkpointManager.discard(checkpoint.id);
				this.notifications.info('Organization cancelled');
				return tally.proposals;
			}

			// Mark checkpoint completed and dispatch deferred tasks (I1)
			const tasks = await this.checkpointManager.complete(checkpoint.id);
			this.dispatchDeferredTasks(tasks);

			await this.reportRun(genOp, tally, cacheUses);

			return tally.proposals;
		});
	}

	/**
	 * Accept a proposal: ensure the target directory exists (created for
	 * `'new-directory'`, already present for `'move'`) and move the note.
	 *
	 * `options.silent` suppresses the success / summary-path Notices and the
	 * view refresh; used by batch auto-accept so callers emit one summary
	 * Notice and refresh once. (Error and "cannot move" Notices still fire.)
	 */
	async acceptProposal(id: string, options?: { silent?: boolean; runId?: string }): Promise<AcceptResult> {
		const queued = await this.store.loadProposal(id);
		if (!queued) {
			this.notifications.info(PROPOSAL_NOT_FOUND);
			return acceptNotApplied('skipped', PROPOSAL_NOT_FOUND);
		}
		// Keyed on the pre-move path; work queued behind us finds no file there and exits early.
		return this.noteQueue.run(queued.sourceNotePath, () => this.applyAccept(id, options));
	}

	/** Queue-free core of acceptProposal; runs holding the note's queue slot (#483). */
	private async applyAccept(id: string, options?: { silent?: boolean; runId?: string; file?: TFile }): Promise<AcceptResult> {
		const proposal = await this.store.loadProposal(id);
		if (!proposal) return acceptNotApplied('skipped', PROPOSAL_NOT_FOUND);
		// Guard against double-acceptance (cascade safety): only act on a
		// still-pending proposal so the note is never moved twice.
		if (proposal.status !== 'pending') return acceptNotApplied('skipped', PROPOSAL_NOT_PENDING);

		try {
			assertVaultRelativePath(proposal.proposedDirectory);
			await ensureFolder(this.plugin.app, proposal.proposedDirectory);

			// Callers that already hold the live TFile pass it so the rename mutates their instance.
			const file = options?.file?.path === proposal.sourceNotePath
				? options.file
				: this.plugin.app.vault.getAbstractFileByPath(proposal.sourceNotePath);
			if (!(file instanceof TFile)) {
				this.notifications.info(SOURCE_NOTE_MISSING);
				await this.store.updateProposalStatus(id, 'rejected');
				return acceptNotApplied('failed', SOURCE_NOTE_MISSING);
			}

			const candidatePath = normalizePath(
				`${proposal.proposedDirectory}/${file.name}`
			);

			// Skip if a file already exists at the destination
			const newPath = this.findAvailablePath(candidatePath);
			if (!newPath) {
				this.notifications.info(
					`Cannot move -- a file already exists at ${candidatePath}`
				);
				return acceptNotApplied('conflict', `A file already exists at ${candidatePath}`);
			}

			// Save snapshot for undo
			const snapshot: OrganizeSnapshot = {
				id: generateId(),
				currentPath: newPath,
				originalPath: file.path,
				movedAt: new Date().toISOString(),
				runId: options?.runId ?? generateId(),
			};
			await this.store.saveSnapshot(snapshot);

			this.accepting.add(id);
			try {
				await this.plugin.app.vault.rename(file, newPath);
				await this.store.updateProposalStatus(id, 'accepted');
			} finally {
				this.accepting.delete(id);
			}

			// Batch callers write one summary for the whole run.
			if (!options?.silent) {
				const moveRecords: MoveRecord[] = [
					{ originalPath: file.path, newPath },
				];
				const summaryPath = await this.writeOrganizeSummary(moveRecords);
				this.notifications.success(`Moved to ${proposal.proposedDirectory}`);
				if (summaryPath) {
					this.notifications.info(
						`Organize summary saved to ${summaryPath}`
					);
				}
				await this.onViewRefreshNeeded?.();
			}
			return acceptApplied([newPath]);
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			this.notifications.notifyError('Failed to accept proposal', error);
			throw new Error(`Accept proposal failed: ${msg}`);
		}
	}

	/**
	 * Auto-accept a freshly created organize proposal (#228), if the organize
	 * auto-accept flag is on. Returns `true` when accepted. This MOVES the note.
	 *
	 * `batch` suppresses the per-proposal Notice (caller emits a summary).
	 */
	private async maybeAutoAccept(proposalId: string, file: TFile, runId: string, batch = false): Promise<boolean> {
		if (!this.shouldAutoAccept()) return false;
		// Callers already hold the note's queue slot (#483), so apply directly.
		const result = await this.applyAccept(proposalId, { silent: batch, runId, file });
		if (!acceptWrote(result)) return false;
		if (!batch) {
			this.notifications.info('Auto-accepted organize proposal');
		}
		return true;
	}

	/**
	 * Reject a proposal: note stays where it is.
	 */
	async rejectProposal(id: string): Promise<void> {
		await this.store.updateProposalStatus(id, 'rejected');
		this.notifications.info('Proposal rejected');
		await this.onViewRefreshNeeded?.();
	}

	/**
	 * Undo an organize move: move the note back to its original location.
	 */
	private async undoOrganize(file: TFile): Promise<void> {
		const snapshot = await this.store.loadSnapshot(file.path);

		if (!snapshot) {
			this.notifications.info('No organize to undo for this note');
			return;
		}

		try {
			assertVaultRelativePath(snapshot.originalPath);
			await this.noteQueue.run(file.path, async () => {
				// Ensure original parent folder still exists
				const originalParent = snapshot.originalPath.substring(
					0,
					snapshot.originalPath.lastIndexOf('/')
				);
				if (originalParent) {
					await ensureFolder(this.plugin.app, originalParent);
				}

				await this.plugin.app.vault.rename(file, snapshot.originalPath);
				await this.store.removeSnapshot(file.path);
				this.notifications.success('Organize undone -- note moved back');
			});
		} catch (error) {
			this.notifications.notifyError('Failed to undo organize', error);
		}
	}

	/**
	 * Move every note of the most recent organize run back to where it was
	 * (see {@link selectLastRun} for how the run is chosen), newest move first,
	 * after an explicit confirmation. Notes missing from their post-move path or
	 * whose original path is now occupied are reported, not forced.
	 */
	async undoOrganizeRun(): Promise<void> {
		const snapshots = await this.store.loadAllSnapshots();
		const checkpoints = await this.checkpointManager.listAll();
		const run = selectLastRun(snapshots, checkpoints);
		if (!run) {
			this.notifications.info('No organize run to undo');
			return;
		}

		const count = run.snapshots.length;
		const when = new Date(run.startedAt).toLocaleString();
		const confirmed = await new ConfirmModal(this.plugin.app, {
			title: 'Undo last organize run?',
			message: `${count} note${count === 1 ? '' : 's'} moved by the organize run started ${when} will be moved back to where ${count === 1 ? 'it was' : 'they were'}.`,
			confirmLabel: 'Move back',
		}).openAndConfirm();
		if (!confirmed) return;

		const op = this.notifications.startOperation('Undoing organize run', 'organize-undo-run');
		const reverted: MoveRecord[] = [];
		const skipped: SkippedRevert[] = [];

		for (let i = 0; i < run.snapshots.length; i++) {
			if (op.cancelled) break;
			const snapshot = run.snapshots[i];
			op.progress(i + 1, count, 'Moving notes back');

			const file = this.plugin.app.vault.getAbstractFileByPath(snapshot.currentPath);
			if (!(file instanceof TFile)) {
				skipped.push({ path: snapshot.currentPath, reason: `note not found; it belonged at ${snapshot.originalPath}` });
				continue;
			}
			try {
				assertVaultRelativePath(snapshot.originalPath);
			} catch {
				skipped.push({ path: snapshot.currentPath, reason: 'the recorded original path is not a valid vault path' });
				continue;
			}
			if (this.plugin.app.vault.getAbstractFileByPath(snapshot.originalPath)) {
				skipped.push({ path: snapshot.currentPath, reason: `original path ${snapshot.originalPath} is occupied` });
				continue;
			}

			try {
				await this.noteQueue.run(file.path, async () => {
					const originalParent = this.getParentPath(snapshot.originalPath);
					if (originalParent) {
						await ensureFolder(this.plugin.app, originalParent);
					}
					await this.plugin.app.vault.rename(file, snapshot.originalPath);
				});
				await this.store.removeSnapshot(snapshot.currentPath);
				reverted.push({ originalPath: snapshot.currentPath, newPath: snapshot.originalPath });
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				skipped.push({ path: snapshot.currentPath, reason: `move back failed: ${msg}` });
			}

			await sleep(0);
		}

		op.finish(`Moved ${reverted.length} note${reverted.length === 1 ? '' : 's'} back — ${skipped.length} need${skipped.length === 1 ? 's' : ''} attention`);

		try {
			const timestamp = new Date().toISOString();
			const summaryPath = buildUndoSummaryPath(timestamp);
			await writeNote(this.plugin.app, summaryPath, generateUndoSummary(reverted, skipped, timestamp));
			this.notifications.info(`Undo summary saved to ${summaryPath}`);
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			console.warn(`[Synapse] Failed to write undo summary: ${msg}`);
		}
	}

	/**
	 * Core logic for organizing a single file.
	 * Returns null if the note is already well-placed.
	 *
	 * Every relocation — into an existing folder or a new one — is a proposal;
	 * the note moves only when organize auto-accept is on (#228), in which case
	 * the proposal is accepted immediately. `batch` suppresses per-proposal
	 * Notices so batch callers can summarize.
	 *
	 * `batchProposedDirs` (when supplied by a batch caller) coalesces new
	 * directory proposals across the run so variants like "model"/"models"
	 * resolve to a single folder (#172).
	 */
	private async organizeFile(
		file: TFile,
		runId: string,
		batch = false,
		batchProposedDirs?: Map<string, string>,
		cacheUse: CacheUse = {}
	): Promise<OrganizeResult | null> {
		const analysis = await this.analyzer.analyze(file, trackAiCache(cacheUse));

		// The lane chose to leave the note where it is: no fallback, no proposal (#558).
		if (analysis.placement?.kind === 'keep') {
			return null;
		}
		if (analysis.topics.length === 0 && analysis.placement?.kind !== 'existing') {
			return null;
		}

		const confidenceThreshold = this.getSettings().organize.organizeConfidenceThreshold;
		// An existing folder leading the System 1 runoff is evidence against a new folder (#558).
		const action = this.matcher.determineAction(analysis, undefined, confidenceThreshold, {
			allowNewDirectory: analysis.placement?.kind !== 'undecided',
		});
		const currentDir = this.getParentPath(file.path);
		const placement = analysis.placement ? { placement: analysis.placement.kind } : {};
		const lane = analysis.lane ? { lane: analysis.lane } : {};

		if (action.type === 'move') {
			// Check if moving to a different directory
			if (action.targetDirectory === currentDir) {
				return null; // Already in the right place
			}

			// Skip if a file already exists at the destination
			if (!this.findAvailablePath(normalizePath(`${action.targetDirectory}/${file.name}`))) {
				return null;
			}

			const proposal: OrganizeProposal = {
				id: generateId(),
				sourceNotePath: file.path,
				proposedDirectory: action.targetDirectory,
				proposalKind: 'move',
				...lane,
				reasoning: moveReasoning(analysis, action.targetDirectory),
				createdAt: new Date().toISOString(),
				status: 'pending',
			};
			await this.store.saveProposal(proposal);

			const autoAccepted = await this.maybeAutoAccept(proposal.id, file, runId, batch);
			return {
				notePath: file.path,
				action,
				proposalCreated: true,
				movedDirectly: autoAccepted,
				autoAccepted,
				...placement,
			};
		}

		// New directory needed -- create a proposal. Within a batch run, coalesce
		// near-identical proposed directories to a single representative (#172).
		const proposedDirectory = batchProposedDirs
			? this.coalesceProposedDirectory(action.targetDirectory, batchProposedDirs)
			: action.targetDirectory;
		const resolvedAction: OrganizeAction =
			proposedDirectory === action.targetDirectory
				? action
				: { ...action, targetDirectory: proposedDirectory };

		const proposal: OrganizeProposal = {
			id: generateId(),
			sourceNotePath: file.path,
			proposedDirectory,
			proposalKind: 'new-directory',
			...lane,
			reasoning: action.reasoning,
			createdAt: new Date().toISOString(),
			status: 'pending',
		};

		await this.store.saveProposal(proposal);

		// Auto-accept the freshly created proposal if enabled (#228).
		const autoAccepted = await this.maybeAutoAccept(proposal.id, file, runId, batch);

		return {
			notePath: file.path,
			action: resolvedAction,
			proposalCreated: true,
			movedDirectly: autoAccepted,
			autoAccepted,
			...placement,
		};
	}

	/**
	 * Resolve a proposed new-directory path against directories already proposed
	 * in this batch run, coalescing exact canonical matches and conservative
	 * near-matches to a single representative folder (#172).
	 */
	private coalesceProposedDirectory(
		directory: string,
		batchProposedDirs: Map<string, string>
	): string {
		const key = canonicalKey(directory);
		if (!key) return directory;

		const exact = batchProposedDirs.get(key);
		if (exact) return exact;

		for (const [existingKey, existingDir] of batchProposedDirs) {
			if (isFuzzyMatch(key, existingKey)) return existingDir;
		}

		batchProposedDirs.set(key, directory);
		return directory;
	}

	private isExcluded(file: TFile): boolean {
		const settings = this.getSettings();
		return (
			isPathExcluded(file.path, 'organize', settings) ||
			matchesExcludeTag(file, settings.organize.excludeTags, this.plugin.app.metadataCache)
		);
	}

	private getParentPath(filePath: string): string {
		const lastSlash = filePath.lastIndexOf('/');
		return lastSlash === -1 ? '' : filePath.slice(0, lastSlash);
	}

	/**
	 * Check whether a file already exists at the given path.
	 * Returns the path unchanged if no conflict exists, or null if occupied.
	 */
	private findAvailablePath(candidatePath: string): string | null {
		const existing = this.plugin.app.vault.getAbstractFileByPath(candidatePath);
		if (existing) {
			console.warn(
				`[Synapse] Skipping move -- file already exists at ${candidatePath}`
			);
			return null;
		}
		return candidatePath;
	}

	/**
	 * Write an organize summary note containing a Mermaid move diagram.
	 * Summaries are stored at .synapse/organize/summaries/{date}-organize-summary.md.
	 * Returns the path of the summary note, or null on failure.
	 */
	private async writeOrganizeSummary(moves: MoveRecord[]): Promise<string | null> {
		try {
			const timestamp = new Date().toISOString();
			const summaryPath = buildSummaryPath(timestamp);
			const content = generateOrganizeSummary(moves, timestamp);
			await writeNote(this.plugin.app, summaryPath, content);
			return summaryPath;
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			console.warn(`[Synapse] Failed to write organize summary: ${msg}`);
			return null;
		}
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

/** Reasoning line for a move into an existing folder. */
function moveReasoning(analysis: ContentAnalysis, targetDirectory: string): string {
	if (analysis.placement?.kind === 'existing') {
		return `The System 1 lane placed this note in "${targetDirectory}" with ${(analysis.placement.confidence * 100).toFixed(0)}% of the runoff.`;
	}
	const labels = analysis.topics.map((t) => `"${t.label}"`).join(', ');
	return labels
		? `Existing folder "${targetDirectory}" best matches this note's topics: ${labels}.`
		: `Existing folder "${targetDirectory}" best matches this note.`;
}

/**
 * Build the vault path for an organize summary note.
 * Format: .synapse/organize/summaries/{YYYY-MM-DD}-organize-summary.md
 * Exported for testing.
 */
export function buildSummaryPath(timestamp: string): string {
	const date = timestamp.split('T')[0] || timestamp;
	return normalizePath(`.synapse/organize/summaries/${date}-organize-summary.md`);
}

// Settings section renderer (#243)
export { renderOrganizeSettings } from './settings-section';
