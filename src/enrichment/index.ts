import { Plugin, TFile } from 'obsidian';
import { extractUrls, findUrls, type ScanTarget, scanScopeLabel } from '../shared';
import { jobOpId, runUnlessGone } from '../shared';
import type { SourceContext } from '../shared';
import { SynapseSettings } from '../settings';
import { CommandRegistrar } from '../commands';
import {
	getMarkdownFiles, NotificationManager, parseFrontmatter,
	CheckpointManager, NoteOperationQueue, generateId, isTwitterUrl, fetchTweetContent, fireAndForget,
	isPathExcluded, matchesExcludeTag, findMatchingRule, reviewAction, openScanFolderPicker,
	trackAiCache, withCacheReport, settleOnThrow, wrapUntrusted,
} from '../shared';
import type { AcceptResult, CacheUse, Checkpoint, CheckpointWorkItem, DeferredTask, OperationHandle, ModuleDeps, FeatureModule } from '../shared';
import { acceptApplied, acceptNotApplied, acceptWrote, PROPOSAL_NOT_FOUND, PROPOSAL_NOT_PENDING, SOURCE_NOTE_MISSING } from '../shared';
import { EnrichmentApplier } from './enrichment-applier';
import { EnrichmentStore } from './enrichment-store';
import { LinkResolver } from './link-resolver';
import { MetadataClassifier } from './metadata-classifier';
import { PromptBuilder } from './prompt-builder';
import { TopicExtractor } from './topic-extractor';
import { AcceptedItems, EnrichmentProposal, EnrichmentResult, EnrichmentTrigger } from './types';
import { VaultAnalyzer } from './vault-analyzer';

export type {
	AcceptedItems,
	EnrichmentProposal,
	EnrichmentResult,
	EnrichmentTrigger,
	TagCandidate,
	InternalLinkCandidate,
	ExternalLinkCandidate,
	WeightConfig,
} from './types';


export class EnrichmentModule implements FeatureModule {
	private plugin: Plugin;
	private getSettings: () => SynapseSettings;
	private notifications: NotificationManager;
	private checkpointManager: CheckpointManager;
	private registrar: CommandRegistrar;
	private noteQueue: NoteOperationQueue;
	private analyzer: VaultAnalyzer;
	private classifier: MetadataClassifier;
	private topicExtractor: TopicExtractor;
	private linkResolver: LinkResolver;
	private promptBuilder: PromptBuilder;
	private applier: EnrichmentApplier;
	private store: EnrichmentStore;

	/** Optional callback to refresh the unified proposal view. Wired by main.ts. */
	onViewRefreshNeeded: (() => Promise<void>) | null = null;

	/** Optional callback to open the unified proposal view. Wired by main.ts (#340). */
	onOpenProposalView: (() => void) | null = null;

	/** Fired after a proposal's accepted items are written (never on scan); wired by main.ts (#213). */
	onEnrichmentApplied: ((filePath: string, ctx?: SourceContext) => void) | null = null;

	/**
	 * Live accessor for the enrichment auto-accept flag (#228). Wired by
	 * main.ts to `() => this.settings.autoAccept.enrichment`. Defaults to
	 * "never auto-accept".
	 */
	private shouldAutoAccept: () => boolean = () => false;

	constructor(deps: ModuleDeps, shouldAutoAccept?: () => boolean) {
		const { plugin, getSettings } = deps;
		this.plugin = plugin;
		this.getSettings = getSettings;
		this.notifications = deps.notifications;
		this.checkpointManager = deps.checkpointManager;
		this.registrar = deps.registrar;
		this.noteQueue = deps.noteQueue;
		if (shouldAutoAccept) this.shouldAutoAccept = shouldAutoAccept;
		this.analyzer = new VaultAnalyzer(plugin.app, getSettings);
		this.classifier = new MetadataClassifier(getSettings);
		this.topicExtractor = new TopicExtractor(plugin.app, this.analyzer, getSettings);
		this.linkResolver = new LinkResolver(plugin.app, this.analyzer, getSettings);
		this.promptBuilder = new PromptBuilder(getSettings);
		this.applier = new EnrichmentApplier(plugin.app, getSettings);
		this.store = new EnrichmentStore(plugin.app, getSettings);
	}

	async onload(): Promise<void> {
		await this.store.init();

		// Invalidate analyzer cache when metadata resolves
		this.plugin.registerEvent(
			this.plugin.app.metadataCache.on('resolved', () => {
				this.analyzer.invalidate();
			})
		);

		this.registrar.register('enrich-current-note', this.getSettings().enrichment.enabled, {
			editorCallback: async (_editor, ctx) => {
				if (ctx.file) {
					await this.enrich(ctx.file.path, 'manual');
				}
			},
		});

		this.registrar.register('scan-vault-enrichment', this.getSettings().enrichment.enabled, {
			callback: () => {
				openScanFolderPicker(this.plugin.app, (scope) => {
					fireAndForget(this.scanVault(scope), 'Scan folder for enrichment', { notifications: this.notifications });
				});
			},
		});

		this.registrar.register('undo-enrichment', this.getSettings().enrichment.enabled, {
			editorCallback: async (_editor, ctx) => {
				if (ctx.file) {
					await this.undoLastEnrichment(ctx.file.path);
				}
			},
		});
	}

	onunload(): void {}

	/** Keeps proposals pointing at a renamed or moved note or folder (#654). */
	async followRename(oldPath: string, newPath: string): Promise<void> {
		if (await this.store.followRename(oldPath, newPath)) await this.refreshView();
	}

	/** Get all pending proposals (called by main.ts for the unified view). */
	async getPendingProposals(): Promise<EnrichmentProposal[]> {
		return this.store.loadPending();
	}

	/**
	 * Resume enrichment from a checkpoint (C1).
	 * Re-enriches the remaining files from the checkpoint.
	 */
	async resumeFromCheckpoint(checkpoint: Checkpoint): Promise<void> {
		this.topicExtractor.clearPending();

		const genOp = this.notifications.startOperation(
			'Resuming enrichment',
			'enrichment-vault-resume', { kind: 'enrichment' }
		);
		return settleOnThrow(genOp, 'Resume failed', async () => {
			const createdProposals: Array<{ id: string; notePath: string }> = [];
			const cacheUses: CacheUse[] = [];
			let proposalCount = 0;

			try {
				for (let i = 0; i < checkpoint.remainingItems.length; i++) {
					if (genOp.cancelled) break;

					const item = checkpoint.remainingItems[i];
					const filePath = item.payload.filePath as string;

					genOp.progress(i + 1, checkpoint.remainingItems.length, 'Resuming enrichment');

					const file = this.plugin.app.vault.getAbstractFileByPath(filePath);
					if (!(file instanceof TFile)) continue;
					if (this.isExcluded(file)) continue;

					const cacheUse: CacheUse = {};
					const id = await runUnlessGone(this.plugin.app, file, () => this.noteQueue.run(
						file.path,
						() => this.enrichFile(file, 'manual', cacheUse)
					));
					cacheUses.push(cacheUse);
					if (id) {
						createdProposals.push({ id, notePath: file.path });
						proposalCount++;
					}

					await this.checkpointManager.completeItem(checkpoint.id, item.id);
				}
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				genOp.error(`Resume failed -- ${msg}`);
				this.topicExtractor.clearPending();
				await this.rejectProposalBatch(createdProposals.map(p => p.id));
				await this.refreshView();
				return;
			}

			if (genOp.cancelled) {
				await this.checkpointManager.discard(checkpoint.id);
				this.topicExtractor.clearPending();
				await this.rejectProposalBatch(createdProposals.map(p => p.id));
				await this.refreshView();
				return;
			}

			// Auto-accept (#228) the resumed proposals. Resume has no Phase 4 merge,
			// so each stored proposal is final. Batch mode: one summary Notice.
			let autoAcceptedCount = 0;
			if (this.shouldAutoAccept()) {
				for (const { id, notePath } of createdProposals) {
					if (await runUnlessGone(this.plugin.app, { path: notePath }, () => this.noteQueue.run(notePath, () => this.maybeAutoAccept(id, true)))) {
						autoAcceptedCount++;
					}
				}
			}

			const tasks = await this.checkpointManager.complete(checkpoint.id);
			this.dispatchDeferredTasks(tasks);
			genOp.finish(
				withCacheReport(`Resumed -- generated ${proposalCount} proposal${proposalCount === 1 ? '' : 's'}`, cacheUses, 'note'),
				reviewAction({
					generated: proposalCount > 0,
					shouldAutoAccept: this.shouldAutoAccept,
					openProposalView: this.onOpenProposalView,
				})
			);
			if (autoAcceptedCount > 0) {
				this.notifications.info(
					`Auto-accepted ${autoAcceptedCount} enrichment proposal${autoAcceptedCount === 1 ? '' : 's'}`
				);
			}
			await this.refreshView();
		});
	}

	/**
	 * Scan every note in the vault for enrichment opportunities.
	 *
	 * Four-phase flow:
	 * 1. Lightweight scan -- collect eligible files, warm analyzer caches
	 * 2. User confirmation
	 * 3. Heavy AI enrichment per file (cancellable, with rollback)
	 * 4. Resolve cross-note new-note candidates -- only topics referenced
	 *    by 2+ notes become new-note link suggestions
	 */
	async scanVault(target?: ScanTarget, skipConfirmation = false, onlyFile?: TFile): Promise<number> {
		const folderLabel = scanScopeLabel(target);
		// -- Phase 1: Collect eligible files & warm caches --
		const scopeLabel = folderLabel ? `Scanning ${folderLabel}` : 'Scanning vault';
		const scanOp = this.notifications.startOperation(
			`${scopeLabel} for enrichment`,
			jobOpId('enrichment-vault-scan', target), { kind: 'enrichment', target: folderLabel ?? 'Whole vault' }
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

			// Warm the vault-wide caches so every note benefits from
			// the full tag index and link graph during enrichment
			this.analyzer.buildTagIndex();
			this.analyzer.buildLinkGraph();
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			scanOp.error(`Vault scan failed -- ${msg}`);
			return 0;
		}

		scanOp.finish(`Found ${eligible.length} notes`);

		if (eligible.length === 0) {
			return 0;
		}

		// -- Phase 2: User confirmation (skipped when called from Fire Synapse) --
		if (!skipConfirmation) {
			const proceed = await this.notifications.confirm(
				`Found ${eligible.length} note${eligible.length === 1 ? '' : 's'} to enrich. Generate proposals?`,
				{ proceedLabel: 'Generate', cancelLabel: 'Skip' }
			);

			if (!proceed) {
				this.notifications.info('Enrichment scan skipped');
				return 0;
			}
		}

		// -- Phase 3: Generate proposals (heavy, cancellable, checkpointed) --
		// Clear any stale pending topics before starting
		this.topicExtractor.clearPending();

		const genOp = this.notifications.startOperation(
			'Generating enrichment proposals',
			jobOpId('enrichment-vault-generate', target), { kind: 'enrichment', target: folderLabel ?? 'Whole vault' }
		);
		return settleOnThrow(genOp, 'Enrichment generation failed', async () => {
			// Track proposal IDs mapped to note paths for Phase 4 injection
			const createdProposals: Array<{ id: string; notePath: string }> = [];
			const cacheUses: CacheUse[] = [];
			let proposalCount = 0;

			// Create checkpoint for resumability
			const checkpointItems: CheckpointWorkItem[] = eligible.map((f, i) => ({
				id: `enrich-${i}-${f.path}`,
				label: f.path,
				payload: { filePath: f.path },
			}));
			const checkpoint = await this.checkpointManager.create({
				module: 'enrichment',
				operationLabel: `Enrichment: vault scan${folderLabel ? ` (${folderLabel})` : ''}`,
				items: checkpointItems,
			});

			// Register deferred task for sidebar refresh (I1)
			await this.checkpointManager.addDeferredTask(checkpoint.id, {
				id: generateId(),
				type: 'refresh-sidebar-view',
				data: {},
			});

			try {
				for (let i = 0; i < eligible.length; i++) {
					if (genOp.cancelled) break;

					genOp.progress(
						i + 1,
						eligible.length,
						'Generating enrichment proposals'
					);
					const cacheUse: CacheUse = {};
					const id = await runUnlessGone(this.plugin.app, eligible[i], () => this.noteQueue.run(
						eligible[i].path,
						() => this.enrichFile(eligible[i], 'manual', cacheUse)
					));
					cacheUses.push(cacheUse);
					if (id) {
						createdProposals.push({ id, notePath: eligible[i].path });
						proposalCount++;
					}

					// Save checkpoint progress
					await this.checkpointManager.completeItem(
						checkpoint.id,
						checkpointItems[i].id
					);
				}
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				genOp.error(`Enrichment generation failed -- ${msg}`);
				this.topicExtractor.clearPending();
				await this.rejectProposalBatch(createdProposals.map(p => p.id));
				await this.refreshView();
				return 0;
			}

			if (genOp.cancelled) {
				// Discard checkpoint on user cancellation (C3)
				await this.checkpointManager.discard(checkpoint.id);
				this.topicExtractor.clearPending();
				await this.rejectProposalBatch(createdProposals.map(p => p.id));
				await this.refreshView();
				return 0;
			}

			// -- Phase 4: Resolve cross-note new-note candidates --
			// Only topics referenced by 2+ notes become new-note suggestions
			const newNoteCandidates = this.topicExtractor.resolveNewNoteCandidates();

			if (newNoteCandidates.size > 0) {
				for (const { id, notePath } of createdProposals) {
					const extras = newNoteCandidates.get(notePath);
					if (!extras || extras.length === 0) continue;

					const proposal = await this.store.load(id);
					if (!proposal) continue;

					// Merge new-note candidates into existing internal links
					await this.store.updateResult(id, {
						...proposal.result,
						internalLinks: this.linkResolver.mergeTopicCandidates(
							extras,
							proposal.result.internalLinks,
							notePath
						),
					});
				}
			}

			// Auto-accept (#228) AFTER Phase 4 so each accepted proposal includes
			// the merged cross-note candidates. Batch mode: one summary Notice.
			let autoAcceptedCount = 0;
			if (this.shouldAutoAccept()) {
				for (const { id, notePath } of createdProposals) {
					if (await runUnlessGone(this.plugin.app, { path: notePath }, () => this.noteQueue.run(notePath, () => this.maybeAutoAccept(id, true)))) {
						autoAcceptedCount++;
					}
				}
			}

			// Mark checkpoint completed and dispatch deferred tasks (I1)
			const tasks = await this.checkpointManager.complete(checkpoint.id);
			this.dispatchDeferredTasks(tasks);
			// Review action only when something was generated AND enrichment
			// auto-accept is off (#366) — the deep-dive rule, centralized.
			genOp.finish(
				withCacheReport(`Generated ${proposalCount} proposal${proposalCount === 1 ? '' : 's'}`, cacheUses, 'note'),
				reviewAction({
					generated: proposalCount > 0,
					shouldAutoAccept: this.shouldAutoAccept,
					openProposalView: this.onOpenProposalView,
				})
			);
			if (autoAcceptedCount > 0) {
				this.notifications.info(
					`Auto-accepted ${autoAcceptedCount} enrichment proposal${autoAcceptedCount === 1 ? '' : 's'}`
				);
			}
			await this.refreshView();
			return proposalCount;
		});
	}

	/**
	 * Generate an enrichment proposal for a note.
	 * Called by main.ts callbacks after other processes complete,
	 * or directly via command for manual enrichment.
	 *
	 * `options.postOp` marks the call as an automatic post-op side effect (the
	 * chained auto-enrich after elaboration/transcription/summarize/deep-dive),
	 * which suppresses the SECONDARY Review toast so auto-accepting a PRIMARY
	 * action doesn't surface an unrelated enrichment Review prompt every time
	 * (#366). The direct `enrich-current-note` command omits it and keeps Review.
	 */
	async enrich(
		filePath: string,
		trigger: EnrichmentTrigger,
		options?: { postOp?: boolean }
	): Promise<void> {
		const file = this.plugin.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) return;

		// Check exclusions. enrich() is dual-mode: a silent post-op callback
		// (elaboration/transcription/summarization/deep-dive) and a manual
		// command. Only the manual path surfaces a Notice naming the rule; all
		// other triggers skip silently (#307).
		if (this.isExcluded(file)) {
			if (trigger === 'manual') {
				const rule = findMatchingRule(file.path, 'enrichment', this.getSettings());
				this.notifications.info(
					rule
						? `Skipped — "${file.path}" is excluded by rule "${rule.pattern}"`
						: 'Note is excluded from enrichment (excluded tag)'
				);
			}
			return;
		}

		const op = this.notifications.startOperation(
			`Enriching ${file.basename}`,
			`enrich-${filePath}`, { kind: 'enrichment', target: filePath }
		);

		await settleOnThrow(op, 'Enrichment failed', () => this.noteQueue.run(file.path, () => this.runEnrichment(file, trigger, op, options)));
	}

	/** One note's enrichment cycle, already holding that note's queue slot (#483). */
	private async runEnrichment(
		file: TFile,
		trigger: EnrichmentTrigger,
		op: OperationHandle,
		options?: { postOp?: boolean }
	): Promise<void> {
		const cacheUse: CacheUse = {};
		try {
			const id = await this.enrichFile(file, trigger, cacheUse);
			// Single-note enrichment has no cross-note evidence for new notes,
			// so discard any accumulated unmatched topics
			this.topicExtractor.clearPending();
			if (id) {
				// Review action only when the proposal stays pending — auto-accept
				// (applied right after) leaves nothing to review, and an automatic
				// post-op run suppresses the secondary Review prompt entirely (#366).
				op.finish(
					withCacheReport('Enrichment proposal created', [cacheUse]),
					reviewAction({
						generated: true,
						shouldAutoAccept: this.shouldAutoAccept,
						openProposalView: this.onOpenProposalView,
						postOp: options?.postOp,
					})
				);
				// Single-note path is final here (no Phase 4 merge), so the
				// stored proposal is fully formed — safe to auto-accept (#228).
				await this.maybeAutoAccept(id);
			} else {
				op.finish(withCacheReport('No enrichments needed', [cacheUse]));
			}
			await this.refreshView();
		} catch (error) {
			this.topicExtractor.clearPending();
			const msg = error instanceof Error ? error.message : String(error);
			op.error(`Enrichment failed -- ${msg}`);
		}
	}

	/**
	 * Core enrichment logic for a single file.
	 * Returns the proposal ID if one was created, null otherwise.
	 */
	private async enrichFile(
		file: TFile,
		trigger: EnrichmentTrigger,
		cacheUse: CacheUse = {}
	): Promise<string | null> {
		const content = await this.plugin.app.vault.read(file);
		const parsed = parseFrontmatter(content);
		const existingTags = this.analyzer.getFileTags(file);
		const existingLinkPaths = [...this.analyzer.getOutgoingLinks(file.path)];
		const existingExternalLinks = this.extractExternalUrls(content);

		// Fetch tweet content for any Twitter URLs so classifiers see it
		const twitterContext = await this.fetchTwitterContext(existingExternalLinks);
		const classifierBody = twitterContext
			? twitterContext + '\n\n' + parsed.body
			: parsed.body;

		const aiOpts = trackAiCache(cacheUse);
		// Run classifiers in parallel
		const [tags, graphLinks, topicLinks, externalLinks, frontmatter] =
			await Promise.all([
				this.classifier.classify(classifierBody, existingTags, aiOpts),
				Promise.resolve(
					this.linkResolver.findInternalLinks(file, existingLinkPaths)
				),
				this.topicExtractor.extractTopics(
					classifierBody,
					file.path,
					existingLinkPaths,
					aiOpts
				),
				this.promptBuilder.suggestExternalLinks(
					classifierBody,
					existingExternalLinks,
					aiOpts
				),
				this.promptBuilder.suggestFrontmatter(
					classifierBody,
					parsed.frontmatter,
					aiOpts,
					(keys) => this.analyzer.buildFrontmatterValueIndex(keys)
				),
			]);

		// Merge topic-extracted links with graph-based links
		const internalLinks = this.linkResolver.mergeTopicCandidates(
			topicLinks,
			graphLinks,
			file.path
		);

		const result: EnrichmentResult = {
			tags,
			internalLinks,
			externalLinks,
			frontmatter,
		};

		const totalItems =
			result.tags.length +
			result.internalLinks.length +
			result.externalLinks.length +
			result.frontmatter.length;

		if (totalItems === 0) return null;

		const proposal: EnrichmentProposal = {
			id: generateId(),
			sourceNotePath: file.path,
			createdAt: new Date().toISOString(),
			triggerSource: trigger,
			result,
			status: 'pending',
		};

		await this.store.save(proposal);
		return proposal.id;
	}

	/** Accept selected items in a proposal (every item when `accepted` is omitted). Called from unified view and the public API. */
	async acceptProposal(
		id: string,
		accepted?: AcceptedItems,
		options?: { silent?: boolean }
	): Promise<AcceptResult> {
		const proposal = await this.store.load(id);
		if (!proposal) return acceptNotApplied('skipped', PROPOSAL_NOT_FOUND);
		return this.noteQueue.run(
			proposal.sourceNotePath,
			() => this.acceptSelected(id, accepted ?? this.buildAcceptAll(proposal.result), options)
		);
	}

	/**
	 * Build an {@link AcceptedItems} that accepts EVERYTHING the proposal
	 * suggested — used for auto-accept (#228), which takes the full generated
	 * result with no manual cherry-picking.
	 */
	private buildAcceptAll(result: EnrichmentResult): AcceptedItems {
		return {
			tags: result.tags.map(t => t.tag),
			internalLinks: result.internalLinks.map(l => l.targetPath),
			externalLinks: result.externalLinks.map(l => l.url),
			frontmatter: result.frontmatter.map(f => f.key),
		};
	}

	/**
	 * Auto-accept a freshly generated enrichment proposal in full (#228), if the
	 * enrichment auto-accept flag is on. Returns `true` when accepted.
	 *
	 * `batch` suppresses the per-proposal Notice/refresh (the caller emits one
	 * summary Notice and refreshes once).
	 */
	private async maybeAutoAccept(proposalId: string, batch = false): Promise<boolean> {
		if (!this.shouldAutoAccept()) return false;
		const proposal = await this.store.load(proposalId);
		// Guard against double-acceptance (cascade safety).
		if (!proposal || proposal.status !== 'pending') return false;
		const acceptAll = this.buildAcceptAll(proposal.result);
		// Callers already hold the note's queue slot (#483), so apply directly.
		if (!acceptWrote(await this.acceptSelected(proposalId, acceptAll, { silent: batch }))) return false;
		if (!batch) {
			this.notifications.info(`Auto-accepted enrichment for ${proposal.sourceNotePath}`);
		}
		return true;
	}

	/** Reject a proposal. Called from unified view. */
	async rejectFromView(id: string): Promise<void> {
		await this.store.updateStatus(id, 'rejected');
		this.notifications.info('Enrichment rejected');
		await this.refreshView();
	}

	private async acceptSelected(
		id: string,
		accepted: AcceptedItems,
		options?: { silent?: boolean }
	): Promise<AcceptResult> {
		const proposal = await this.store.load(id);
		if (!proposal) return acceptNotApplied('skipped', PROPOSAL_NOT_FOUND);
		// Guard against double-acceptance (cascade safety).
		if (proposal.status !== 'pending') return acceptNotApplied('skipped', PROPOSAL_NOT_PENDING);

		const hasItems =
			accepted.tags.length > 0 ||
			accepted.internalLinks.length > 0 ||
			accepted.externalLinks.length > 0 ||
			accepted.frontmatter.length > 0;

		if (!hasItems) {
			await this.rejectFromView(id);
			return acceptNotApplied('skipped', 'No items selected; the proposal was rejected');
		}
		if (!(this.plugin.app.vault.getAbstractFileByPath(proposal.sourceNotePath) instanceof TFile)) {
			if (!options?.silent) this.notifications.info(SOURCE_NOTE_MISSING);
			await this.store.updateStatus(id, 'rejected');
			await this.refreshView();
			return acceptNotApplied('failed', SOURCE_NOTE_MISSING);
		}

		await this.applier.apply(proposal, accepted);
		if (this.onEnrichmentApplied) {
			const noteFile = this.plugin.app.vault.getAbstractFileByPath(proposal.sourceNotePath);
			const body = noteFile instanceof TFile ? await this.plugin.app.vault.cachedRead(noteFile) : '';
			this.onEnrichmentApplied(proposal.sourceNotePath, { sourceUrls: extractUrls(body), producedRegion: { kind: 'whole-note' } });
		}

		const totalAvailable =
			proposal.result.tags.length +
			proposal.result.internalLinks.length +
			proposal.result.externalLinks.length +
			proposal.result.frontmatter.length;
		const totalAccepted =
			accepted.tags.length +
			accepted.internalLinks.length +
			accepted.externalLinks.length +
			accepted.frontmatter.length;

		const status =
			totalAccepted < totalAvailable ? 'partially-accepted' : 'accepted';

		await this.store.updateStatus(id, status, accepted);
		if (!options?.silent) {
			this.notifications.success(`Enrichment ${status}`);
			await this.refreshView();
		}
		return acceptApplied([proposal.sourceNotePath], status === 'partially-accepted', status === 'partially-accepted' ? 'Some items were not selected' : undefined);
	}

	private async rejectProposalBatch(ids: string[]): Promise<void> {
		for (const id of ids) {
			await this.store.updateStatus(id, 'rejected');
		}
	}

	private async undoLastEnrichment(filePath: string): Promise<void> {
		const proposals = await this.store.loadForNote(filePath);
		const accepted = proposals
			.filter(p => p.status === 'accepted' || p.status === 'partially-accepted')
			.sort(
				(a, b) =>
					new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
			);

		if (accepted.length === 0) {
			this.notifications.info('No enrichments to undo');
			return;
		}

		const latest = accepted[0];
		await this.applier.undo(latest);
		await this.store.updateStatus(latest.id, 'rejected');
		this.notifications.success('Enrichment undone');
	}

	private async refreshView(): Promise<void> {
		await this.onViewRefreshNeeded?.();
	}

	private isExcluded(file: TFile): boolean {
		const settings = this.getSettings();
		return (
			isPathExcluded(file.path, 'enrichment', settings) ||
			matchesExcludeTag(file, settings.enrichment.excludeTags, this.plugin.app.metadataCache)
		);
	}

	private async fetchTwitterContext(urls: string[]): Promise<string> {
		const twitterUrls = urls.filter(u => isTwitterUrl(u)).slice(0, 3);
		if (twitterUrls.length === 0) return '';

		const parts: string[] = [];
		for (const url of twitterUrls) {
			try {
				const text = await fetchTweetContent(url, 500);
				parts.push(wrapUntrusted(text, url));
			} catch {
				// Non-fatal — skip tweets that can't be fetched
			}
		}
		return parts.join('\n\n');
	}

	private extractExternalUrls(content: string): string[] {
		return findUrls(content).map(m => m.url);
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

// Settings section renderer (#243)
export { renderEnrichmentSettings } from './settings-section';
