import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import type { Plugin, TFile } from 'obsidian';
import { IllustrateModule } from './index';
import { IllustrateStore } from './proposal-store';
import { NoteAnalyzer } from './note-analyzer';
import { AssetWriter } from './asset-writer';
import { WikimediaProvider } from './providers/wikimedia';
import { OpenverseProvider } from './providers/openverse';
import * as linkedPages from './linked-pages';
import { toSourceCandidate } from './providers/source';
import { buildPhotoBlock } from './inserter';
import { DEFAULT_SETTINGS, type SynapseSettings } from '../settings';
import { createMockApp, mockFile as rawFile, createMockCheckpointManager, makeModuleDeps } from '../__test-utils__/mock-factories';
import type { CheckpointManager, NotificationManager, NoticeAction } from '../shared';
import type { CommandRegistrar } from '../commands';
import type { IllustrateProposal, MediaCandidate } from './types';

const mockFile = (path: string): TFile => rawFile(path) as unknown as TFile;

const candidate: MediaCandidate = {
	provider: 'wikimedia', title: 'Red panda.jpg', fileUrl: 'https://upload.wikimedia.org/rp.jpg', thumbnailUrl: 'https://t.example/rp.jpg',
	pageUrl: 'https://commons.wikimedia.org/wiki/File:Red_panda.jpg', license: 'CC BY-SA', licenseUrl: 'https://cc.example/by-sa', attribution: 'Jane',
};

function proposal(): IllustrateProposal {
	return {
		id: 'prop1', sourceNotePath: 'notes/a.md', createdAt: '2026-01-01T00:00:00Z', status: 'pending',
		items: [
			{ id: 'i-photo', kind: 'photo', anchor: '## Habitat', caption: 'A red panda', rationale: '', candidate },
			{ id: 'i-diagram', kind: 'diagram', anchor: '## Lifecycle', caption: 'Lifecycle', rationale: '', mermaid: 'flowchart TD\nA --> B' },
		],
	};
}

const NOTE = ['# Red panda', '', '## Habitat', 'Forests.', '', '## Lifecycle', 'Birth to death.'].join('\n');

function makeOp(cancelled = false) {
	return { update: vi.fn(), progress: vi.fn(), finish: vi.fn(), error: vi.fn(), cancelled };
}

interface MockNotifications {
	info: Mock; success: Mock; notifyError: Mock; confirm: Mock;
	startOperation: Mock<(label: string, id?: string) => ReturnType<typeof makeOp>>;
	trackInProgress: Mock<(label: string, meta: unknown) => () => void>;
}

describe('IllustrateModule', () => {
	let app: ReturnType<typeof createMockApp>;
	let settings: SynapseSettings;
	let notifications: MockNotifications;
	let checkpointManager: ReturnType<typeof createMockCheckpointManager>;
	let registrar: { register: Mock };
	let module: IllustrateModule;
	let autoAccept: boolean;
	let op: ReturnType<typeof makeOp>;

	beforeEach(() => {
		app = createMockApp();
		app.vault.read.mockResolvedValue(NOTE);
		app.vault.cachedRead.mockResolvedValue('word '.repeat(100));
		settings = structuredClone(DEFAULT_SETTINGS);
		settings.illustrate.enabled = true;
		op = makeOp();
		notifications = {
			info: vi.fn(), success: vi.fn(), notifyError: vi.fn(), confirm: vi.fn().mockResolvedValue(true),
			startOperation: vi.fn().mockReturnValue(op),
			trackInProgress: vi.fn(() => () => {}),
		};
		checkpointManager = createMockCheckpointManager();
		registrar = { register: vi.fn() };
		autoAccept = false;
		vi.spyOn(IllustrateStore.prototype, 'init').mockResolvedValue(undefined);
		vi.spyOn(IllustrateStore.prototype, 'save').mockResolvedValue(undefined);
		vi.spyOn(IllustrateStore.prototype, 'updateStatus').mockResolvedValue(undefined);
		vi.spyOn(IllustrateStore.prototype, 'load').mockResolvedValue(proposal());
		vi.spyOn(OpenverseProvider.prototype, 'search').mockResolvedValue([]);
		module = new IllustrateModule(makeModuleDeps({
			plugin: { app } as unknown as Plugin,
			getSettings: () => settings,
			notifications: notifications as unknown as NotificationManager,
			checkpointManager: checkpointManager as unknown as CheckpointManager,
			registrar: registrar as unknown as CommandRegistrar,
		}), () => autoAccept);
	});

	afterEach(() => vi.restoreAllMocks());

	it('registers both commands gated on the enabled flag', async () => {
		await module.onload();
		const ids = registrar.register.mock.calls.map((call) => call[0] as string);
		expect(ids).toEqual(['illustrate-current-note', 'illustrate-folder']);
		expect(registrar.register.mock.calls.every((call) => call[1] === true)).toBe(true);
	});

	describe('acceptProposal', () => {
		it('downloads the photo, inserts both blocks at their anchors, and marks the proposal accepted', async () => {
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			vi.spyOn(AssetWriter.prototype, 'download').mockResolvedValue(mockFile('attachments/red-panda.jpg'));
			const result = await module.acceptProposal('prop1', ['i-photo', 'i-diagram']);
			expect(result).toEqual({ status: 'applied', written: ['notes/a.md', 'attachments/red-panda.jpg'] });
			const written = (await app.vault.process.mock.results[0].value) as string;
			expect(written).toContain('## Habitat\nForests.\n\n![[attachments/red-panda.jpg]]\n\n> [!note|synapse-illustrate] A red panda\n> Source: [Red panda.jpg](https://commons.wikimedia.org/wiki/File:Red_panda.jpg) · License: [CC BY-SA](https://cc.example/by-sa) · Jane\n\n## Lifecycle');
			expect(written).toContain('## Lifecycle\nBirth to death.\n\n```mermaid\nflowchart TD\nA --> B\n```');
			expect(IllustrateStore.prototype.updateStatus).toHaveBeenCalledWith('prop1', 'accepted', ['i-photo', 'i-diagram']);
			expect(notifications.success).toHaveBeenCalledWith('Inserted 2 visuals');
		});

		it('falls back to a remote embed when the download fails and reports partial acceptance', async () => {
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			vi.spyOn(AssetWriter.prototype, 'download').mockRejectedValue(new Error('offline'));
			const result = await module.acceptProposal('prop1', ['i-photo']);
			expect(result).toEqual({ status: 'partial', written: ['notes/a.md'], reason: 'Some items were not selected' });
			const written = (await app.vault.process.mock.results[0].value) as string;
			expect(written).toContain('![A red panda](https://upload.wikimedia.org/rp.jpg)');
			expect(notifications.info.mock.calls[0][0]).toContain('offline');
			expect(IllustrateStore.prototype.updateStatus).toHaveBeenCalledWith('prop1', 'partially-accepted', ['i-photo']);
		});

		it('unlinks caption wikilinks to missing notes and keeps the embed (#581)', async () => {
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			app.metadataCache.getFirstLinkpathDest.mockImplementation((lp: string) => (lp === 'Red panda' ? mockFile('Red panda.md') : null));
			vi.spyOn(AssetWriter.prototype, 'download').mockResolvedValue(mockFile('attachments/red-panda.jpg'));
			const p = proposal();
			p.items[0].caption = 'A [[Red panda]] in a [[Bamboo Forest|forest]]';
			vi.mocked(IllustrateStore.prototype.load).mockResolvedValue(p);

			await module.acceptProposal('prop1', ['i-photo']);

			const written = (await app.vault.process.mock.results[0].value) as string;
			expect(written).toContain('![[attachments/red-panda.jpg]]');
			expect(written).toContain('> [!note|synapse-illustrate] A [[Red panda]] in a forest\n');
		});

		it('embeds the remote URL without downloading when preferDownload is off', async () => {
			settings.illustrate.preferDownload = false;
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			const download = vi.spyOn(AssetWriter.prototype, 'download');
			await module.acceptProposal('prop1', ['i-photo']);
			expect(download).not.toHaveBeenCalled();
		});

		it('rejects when nothing is selected and refuses non-pending proposals', async () => {
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			expect((await module.acceptProposal('prop1', [])).status).toBe('skipped');
			expect(IllustrateStore.prototype.updateStatus).toHaveBeenCalledWith('prop1', 'rejected');
			vi.mocked(IllustrateStore.prototype.load).mockResolvedValue({ ...proposal(), status: 'accepted' });
			expect(await module.acceptProposal('prop1', ['i-photo'])).toEqual({ status: 'skipped', written: [], reason: 'Proposal is not pending' });
			expect(app.vault.process).not.toHaveBeenCalled();
		});
	});

	describe('illustrateNote', () => {
		it('analyzes the note, sources a licensed photo, and stores a proposal', async () => {
			settings.illustrate.mermaid = true;
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([
				{ kind: 'photo', anchor: '## Habitat', caption: 'c', rationale: '', query: 'red panda' },
				{ kind: 'chart', anchor: '## Lifecycle', caption: 'n', rationale: '', chart: { title: 'T', xLabels: ['a'], series: [{ values: [1] }] } },
			]);
			vi.spyOn(WikimediaProvider.prototype, 'search').mockResolvedValue([{ ...candidate, license: 'CC BY-NC' }, candidate]);
			await module.illustrateNote('notes/a.md');
			const saved = vi.mocked(IllustrateStore.prototype.save).mock.calls[0][0];
			expect(saved.items.map((i) => i.kind)).toEqual(['photo', 'chart']);
			expect(saved.items[0]).toMatchObject({ candidate: { license: 'CC BY-SA' }, placement: { strategy: 'after-section-lead', line: 3, matchedText: '## Habitat' } });
			expect(op.finish).toHaveBeenCalledWith('Illustration proposal created', expect.objectContaining({ label: 'Review' }) as NoticeAction);
		});

		it('keeps only photo items when the Mermaid toggle is off (#549)', async () => {
			settings.illustrate.mermaid = false;
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([
				{ kind: 'diagram', anchor: '## Lifecycle', caption: 'd', rationale: '', mermaid: 'flowchart TD\nA --> B' },
				{ kind: 'photo', anchor: '## Habitat', caption: 'c', rationale: '', query: 'red panda' },
				{ kind: 'chart', anchor: '## Lifecycle', caption: 'n', rationale: '', chart: { title: 'T', xLabels: ['a'], series: [{ values: [1] }] } },
			]);
			vi.spyOn(WikimediaProvider.prototype, 'search').mockResolvedValue([candidate]);
			await module.illustrateNote('notes/a.md');
			const saved = vi.mocked(IllustrateStore.prototype.save).mock.calls[0][0];
			expect(saved.items.map((i) => i.kind)).toEqual(['photo']);
		});

		it('stops with a notice when no photo provider and no Mermaid output is enabled', async () => {
			settings.illustrate.mermaid = false;
			settings.illustrate.providers = { wikimedia: false, openverse: false };
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			const analyze = vi.spyOn(NoteAnalyzer.prototype, 'analyze');
			await module.illustrateNote('notes/a.md');
			expect(analyze).not.toHaveBeenCalled();
			expect(notifications.startOperation).not.toHaveBeenCalled();
			expect(notifications.info.mock.calls[0][0]).toContain('Mermaid');
		});

		it('drops a photo spot when no provider returns an allowed license', async () => {
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([
				{ kind: 'photo', anchor: '## Habitat', caption: 'c', rationale: '', query: 'red panda' },
			]);
			vi.spyOn(WikimediaProvider.prototype, 'search').mockRejectedValue(new Error('down'));
			await module.illustrateNote('notes/a.md');
			expect(IllustrateStore.prototype.save).not.toHaveBeenCalled();
			expect(op.finish).toHaveBeenCalledWith('No visuals proposed for this note');
		});

		it('skips excluded paths with a notice naming the rule', async () => {
			settings.exclusions.push({ pattern: 'notes/**', features: ['illustrate'] });
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			const analyze = vi.spyOn(NoteAnalyzer.prototype, 'analyze');
			await module.illustrateNote('notes/a.md');
			expect(analyze).not.toHaveBeenCalled();
			expect(notifications.info.mock.calls[0][0]).toContain('notes/**');
		});
	});

	describe('illustrateNote with a post-op context (#213)', () => {
		const ctx = {
			sourceUrls: ['https://example.com/pandas'],
			sourceImages: [{ url: 'https://example.com/panda.jpg', alt: 'A red panda in a tree', pageUrl: 'https://example.com/pandas', title: 'Pandas' }],
		};

		beforeEach(() => {
			settings.illustrate.licenseFilter.push('Source page');
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([
				{ kind: 'photo', anchor: '## Habitat', caption: 'c', rationale: '', query: 'red panda' },
			]);
		});

		it('prefers the source image over repositories and runs without an operation toast', async () => {
			const wikimedia = vi.spyOn(WikimediaProvider.prototype, 'search').mockResolvedValue([candidate]);
			await module.illustrateNote('notes/a.md', ctx);
			expect(wikimedia).not.toHaveBeenCalled();
			expect(notifications.startOperation).not.toHaveBeenCalled();
			const saved = vi.mocked(IllustrateStore.prototype.save).mock.calls[0][0];
			expect(saved.items[0]).toMatchObject({ candidate: { provider: 'source', fileUrl: 'https://example.com/panda.jpg', license: 'Source page', pageUrl: 'https://example.com/pandas' } });
		});

		it('falls back to repositories when the source images are blocked by the license filter', async () => {
			settings.illustrate.licenseFilter = ['CC BY-SA'];
			vi.spyOn(WikimediaProvider.prototype, 'search').mockResolvedValue([candidate]);
			await module.illustrateNote('notes/a.md', ctx);
			const saved = vi.mocked(IllustrateStore.prototype.save).mock.calls[0][0];
			expect(saved.items[0]).toMatchObject({ candidate: { provider: 'wikimedia' } });
		});

		it('fetches linked pages only when enabled and source images are scarce, within the page cap', async () => {
			const fetchSpy = vi.spyOn(linkedPages, 'fetchLinkedPageImages').mockResolvedValue([]);
			vi.spyOn(WikimediaProvider.prototype, 'search').mockResolvedValue([]);
			await module.illustrateNote('notes/a.md', { sourceUrls: ctx.sourceUrls });
			expect(fetchSpy).not.toHaveBeenCalled();
			settings.illustrate.fetchLinkedPages = true;
			settings.illustrate.maxLinkedPagesPerNote = 2;
			await module.illustrateNote('notes/a.md', { sourceUrls: ctx.sourceUrls });
			expect(fetchSpy).toHaveBeenCalledWith(ctx.sourceUrls, { maxPages: 2, maxImages: 12 });
		});

		it('never reports a sidebar refresh failure as an illustration failure', async () => {
			vi.spyOn(WikimediaProvider.prototype, 'search').mockResolvedValue([candidate]);
			module.onViewRefreshNeeded = vi.fn().mockRejectedValue(new Error('view.setItems is not a function'));
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			await module.illustrateNote('notes/a.md', ctx);
			expect(IllustrateStore.prototype.save).toHaveBeenCalledTimes(1);
			expect(notifications.notifyError).not.toHaveBeenCalled();
			expect(warn.mock.calls[0][0]).toContain('proposal view refresh failed');
		});

		it('drops Mermaid spots on the chained path when the toggle is off (#549)', async () => {
			settings.illustrate.mermaid = false;
			vi.mocked(NoteAnalyzer.prototype.analyze).mockResolvedValue([
				{ kind: 'chart', anchor: '## Lifecycle', caption: 'n', rationale: '', chart: { title: 'T', xLabels: ['a'], series: [{ values: [1] }] } },
				{ kind: 'photo', anchor: '## Habitat', caption: 'c', rationale: '', query: 'red panda' },
			]);
			await module.illustrateNote('notes/a.md', ctx);
			const saved = vi.mocked(IllustrateStore.prototype.save).mock.calls[0][0];
			expect(saved.items.map((i) => i.kind)).toEqual(['photo']);
			expect(saved.items[0]).toMatchObject({ candidate: { provider: 'source' } });
		});

		it('respects the word gate and exclusions silently', async () => {
			app.vault.cachedRead.mockResolvedValue('tiny');
			const analyze = vi.mocked(NoteAnalyzer.prototype.analyze);
			await module.illustrateNote('notes/a.md', ctx);
			expect(analyze).not.toHaveBeenCalled();
			expect(notifications.info).not.toHaveBeenCalled();
		});
	});

	describe('one placement per image (#583)', () => {
		const wings = { url: 'https://example.com/wings.jpg', alt: 'Red panda in a tree', pageUrl: 'https://example.com/pandas' };
		const ovCandidate: MediaCandidate = { ...candidate, provider: 'openverse', title: 'Panda.jpg', fileUrl: 'https://ov.example/p.jpg', pageUrl: 'https://ov.example/p' };

		beforeEach(() => {
			settings.illustrate.licenseFilter.push('Source page');
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
		});

		function savedItems() {
			return vi.mocked(IllustrateStore.prototype.save).mock.calls[0][0].items;
		}

		it('places a lone source image once, at the best-matching spot, and drops spots with nothing else', async () => {
			vi.spyOn(WikimediaProvider.prototype, 'search').mockResolvedValue([]);
			vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([
				{ kind: 'photo', anchor: '## Habitat', caption: 'c', rationale: '', query: 'panda' },
				{ kind: 'photo', anchor: '## Lifecycle', caption: 'c', rationale: '', query: 'red panda tree' },
			]);
			await module.illustrateNote('notes/a.md', { sourceImages: [wings] });
			const items = savedItems();
			expect(items).toHaveLength(1);
			expect(items[0]).toMatchObject({ anchor: '## Lifecycle', candidate: { fileUrl: wings.url } });
		});

		it('breaks a relevance tie by note order, not analyzer order', async () => {
			vi.spyOn(WikimediaProvider.prototype, 'search').mockResolvedValue([]);
			vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([
				{ kind: 'photo', anchor: '## Lifecycle', caption: 'c', rationale: '', query: 'red panda' },
				{ kind: 'photo', anchor: '## Habitat', caption: 'c', rationale: '', query: 'red panda' },
			]);
			await module.illustrateNote('notes/a.md', { sourceImages: [wings] });
			expect(savedItems().map((i) => i.anchor)).toEqual(['## Habitat']);
		});

		it('falls losing spots through to stock providers without repeating any image', async () => {
			vi.spyOn(WikimediaProvider.prototype, 'search').mockResolvedValue([candidate]);
			vi.mocked(OpenverseProvider.prototype.search).mockResolvedValue([ovCandidate]);
			vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([
				{ kind: 'photo', anchor: '## Habitat', caption: 'a', rationale: '', query: 'red panda tree' },
				{ kind: 'photo', anchor: '## Lifecycle', caption: 'b', rationale: '', query: 'red panda' },
				{ kind: 'photo', anchor: '# Red panda', caption: 'd', rationale: '', query: 'panda food' },
			]);
			await module.illustrateNote('notes/a.md', { sourceImages: [wings] });
			const items = savedItems();
			expect(items.map((i) => (i.kind === 'photo' ? i.candidate.fileUrl : null))).toEqual([wings.url, ovCandidate.fileUrl, candidate.fileUrl]);
		});

		it('skips a photo whose remote image is already embedded under another caption', async () => {
			const items = [{ id: 'i-photo', kind: 'photo' as const, anchor: '## Habitat', caption: 'Another caption', rationale: '', candidate }];
			vi.mocked(IllustrateStore.prototype.load).mockResolvedValue({ ...proposal(), items });
			app.vault.read.mockResolvedValue(NOTE + '\n\n![A red panda](https://upload.wikimedia.org/rp.jpg)');
			expect(await module.acceptProposal('prop1', ['i-photo'])).toEqual({ status: 'skipped', written: [], reason: 'Every accepted item is already in the note' });
			expect(app.vault.process).not.toHaveBeenCalled();
			expect(notifications.success).toHaveBeenCalledWith('Inserted 0 visuals (1 already present)');
		});

		it('accepts a second blank-alt image from a page whose first image is already embedded', async () => {
			const page = { pageUrl: 'https://example.com/pandas', title: 'Red pandas' };
			const first = toSourceCandidate({ url: 'https://example.com/one.jpg', ...page });
			const second = toSourceCandidate({ url: 'https://example.com/two.jpg', ...page });
			const items = [{ id: 'p2', kind: 'photo' as const, anchor: '## Lifecycle', caption: 'Two', rationale: '', candidate: second }];
			vi.mocked(IllustrateStore.prototype.load).mockResolvedValue({ ...proposal(), items });
			const firstItem = { id: 'p1', kind: 'photo' as const, anchor: '## Habitat', caption: 'One', rationale: '', candidate: first };
			app.vault.read.mockResolvedValue(NOTE + '\n\n' + buildPhotoBlock(firstItem, 'attachments/one.jpg'));
			vi.spyOn(AssetWriter.prototype, 'download').mockResolvedValue(mockFile('attachments/two.jpg'));
			await module.acceptProposal('prop1', ['p2']);
			expect(notifications.success).toHaveBeenCalledWith('Inserted 1 visual');
		});

		it('embeds an image shared by two accepted items only once', async () => {
			vi.mocked(IllustrateStore.prototype.load).mockResolvedValue({
				...proposal(),
				items: [
					{ id: 'p1', kind: 'photo', anchor: '## Habitat', caption: 'One', rationale: '', candidate },
					{ id: 'p2', kind: 'photo', anchor: '## Lifecycle', caption: 'Two', rationale: '', candidate },
				],
			});
			const download = vi.spyOn(AssetWriter.prototype, 'download').mockResolvedValue(mockFile('attachments/red-panda.jpg'));
			expect(await module.acceptProposal('prop1', ['p1', 'p2'])).toEqual({
				status: 'partial', written: ['notes/a.md', 'attachments/red-panda.jpg'], reason: '1 item was already present',
			});
			const written = (await app.vault.process.mock.results[0].value) as string;
			expect(download).toHaveBeenCalledTimes(1);
			expect(written.split('![[attachments/red-panda.jpg]]')).toHaveLength(2);
			expect(notifications.success).toHaveBeenCalledWith('Inserted 1 visual (1 already present)');
		});
	});

	describe('region-targeted insertion and duplicate guards (#213)', () => {
		const SUMMARY_NOTE = [
			'# Piracy', '', 'Intro.', '',
			'> [!synapse-summary] Combined summary (2 items)', '> ## Overview', '> Piracy peaked in the 1700s.', '>', '> It declined later.', '',
			'> [!synapse-enrichment] References', '> - [a](https://a)',
		].join('\n');
		const region = { kind: 'callout' as const, calloutType: 'synapse-summary', title: 'Combined summary (2 items)' };
		const longSummary = SUMMARY_NOTE.replace('> It declined later.', '> ' + 'word '.repeat(100));

		it('hands the analyzer only the region text and resolves placements inside the callout', async () => {
			settings.illustrate.mermaid = true;
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			app.vault.read.mockResolvedValue(longSummary);
			app.vault.cachedRead.mockResolvedValue(longSummary);
			const analyze = vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([
				{ kind: 'diagram', anchor: 'Piracy peaked in the 1700s.', caption: 'Timeline', rationale: '', mermaid: 'flowchart TD\nA' },
			]);
			await module.illustrateNote('notes/a.md', { sourceUrls: [], producedRegion: region });
			expect(analyze.mock.calls[0][1]).toBe('[!synapse-summary] Combined summary (2 items)\n## Overview\nPiracy peaked in the 1700s.\n\n' + 'word '.repeat(100));
			const saved = vi.mocked(IllustrateStore.prototype.save).mock.calls[0][0];
			expect(saved.items[0]).toMatchObject({ region, placement: { line: 6, container: { prefix: '> ', label: 'summary' } } });
		});

		it('locates the region when the summary callout uses the base|metadata form', async () => {
			const modern = longSummary.replace('> [!synapse-summary] Combined summary (2 items)', '> [!summary|synapse-summary] Combined summary (2 items)');
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			app.vault.read.mockResolvedValue(modern);
			app.vault.cachedRead.mockResolvedValue(modern);
			const analyze = vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([]);
			await module.illustrateNote('notes/a.md', { sourceUrls: [], producedRegion: region });
			expect(analyze.mock.calls[0][1]).toBe('[!summary|synapse-summary] Combined summary (2 items)\n## Overview\nPiracy peaked in the 1700s.\n\n' + 'word '.repeat(100));
		});

		it('inserts accepted items inside the summary callout with every line prefixed', async () => {
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			app.vault.read.mockResolvedValue(SUMMARY_NOTE);
			vi.mocked(IllustrateStore.prototype.load).mockResolvedValue({
				...proposal(),
				items: [{ id: 'i-diagram', kind: 'diagram', anchor: 'Piracy peaked in the 1700s.', caption: 'Timeline', rationale: '', mermaid: 'flowchart TD\nA --> B', region }],
			});
			await module.acceptProposal('prop1', ['i-diagram']);
			const written = (await app.vault.process.mock.results[0].value) as string;
			expect(written.split('\n').slice(6, 14)).toEqual([
				'> Piracy peaked in the 1700s.', '>', '> ```mermaid', '> flowchart TD', '> A --> B', '> ```', '>', '> > [!note|synapse-illustrate] Timeline',
			]);
			expect(written).toContain('> > Diagram generated from this note\n>\n> It declined later.');
		});

		it('keeps the ad hoc path outside containers', async () => {
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			app.vault.read.mockResolvedValue(SUMMARY_NOTE);
			vi.mocked(IllustrateStore.prototype.load).mockResolvedValue({
				...proposal(),
				items: [{ id: 'i-diagram', kind: 'diagram', anchor: 'Piracy peaked in the 1700s.', caption: 'Timeline', rationale: '', mermaid: 'flowchart TD\nA --> B' }],
			});
			await module.acceptProposal('prop1', ['i-diagram']);
			const written = (await app.vault.process.mock.results[0].value) as string;
			expect(written).toContain('> It declined later.\n\n```mermaid\nflowchart TD\nA --> B\n```\n\n> [!note|synapse-illustrate] Timeline');
		});

		it('skips a chained run while one is in flight or a proposal is pending, and a region already illustrated', async () => {
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			app.vault.read.mockResolvedValue(longSummary);
			app.vault.cachedRead.mockResolvedValue(longSummary);
			const analyze = vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([]);
			const ctx = { sourceUrls: [], producedRegion: region };
			await Promise.all([module.illustrateNote('notes/a.md', ctx), module.illustrateNote('notes/a.md', ctx)]);
			expect(analyze).toHaveBeenCalledTimes(1);

			vi.spyOn(IllustrateStore.prototype, 'loadPending').mockResolvedValue([proposal()]);
			await module.illustrateNote('notes/a.md', ctx);
			expect(analyze).toHaveBeenCalledTimes(1);

			vi.mocked(IllustrateStore.prototype.loadPending).mockResolvedValue([]);
			const illustrated = longSummary.replace('> ## Overview', '> > [!synapse-illustrate] Already\n> ## Overview');
			app.vault.read.mockResolvedValue(illustrated);
			await module.illustrateNote('notes/a.md', ctx);
			expect(analyze).toHaveBeenCalledTimes(1);
		});

		it('never inserts the same visual twice', async () => {
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			const already = NOTE + '\n\n```mermaid\nflowchart TD\nA --> B\n```\n\n> [!synapse-illustrate] A red panda\n> Source: x';
			app.vault.read.mockResolvedValue(already);
			await module.acceptProposal('prop1', ['i-photo', 'i-diagram']);
			expect(app.vault.process).not.toHaveBeenCalled();
			expect(notifications.success).toHaveBeenCalledWith('Inserted 0 visuals (2 already present)');
			expect(IllustrateStore.prototype.updateStatus).toHaveBeenCalledWith('prop1', 'accepted', ['i-photo', 'i-diagram']);
		});

		it('recognises an existing caption callout in the base|metadata form', async () => {
			app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
			const already = NOTE + '\n\n```mermaid\nflowchart TD\nA --> B\n```\n\n> [!note|synapse-illustrate] A red panda\n> Source: x';
			app.vault.read.mockResolvedValue(already);
			await module.acceptProposal('prop1', ['i-photo', 'i-diagram']);
			expect(app.vault.process).not.toHaveBeenCalled();
			expect(notifications.success).toHaveBeenCalledWith('Inserted 0 visuals (2 already present)');
		});
	});

	describe('scanVault', () => {
		it('checkpoints eligible notes, builds proposals, and auto-accepts when enabled', async () => {
			autoAccept = true;
			settings.illustrate.mermaid = true;
			const files = [mockFile('notes/a.md'), mockFile('notes/short.md')];
			app.vault.getMarkdownFiles.mockReturnValue(files);
			app.vault.cachedRead.mockImplementation((file: { path: string }) => Promise.resolve(file.path === 'notes/short.md' ? 'tiny' : 'word '.repeat(100)));
			app.vault.getAbstractFileByPath.mockImplementation((path: string) => files.find((f) => f.path === path) ?? null);
			vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([
				{ kind: 'diagram', anchor: '## Lifecycle', caption: 'L', rationale: '', mermaid: 'flowchart TD\nA' },
			]);
			const count = await module.scanVault('notes', true);
			expect(count).toBe(1);
			expect(checkpointManager.create).toHaveBeenCalledWith(expect.objectContaining({ module: 'illustrate', items: [expect.objectContaining({ label: 'notes/a.md' })] }));
			expect(checkpointManager.completeItem).toHaveBeenCalledTimes(1);
			expect(checkpointManager.complete).toHaveBeenCalled();
			expect(app.vault.process).toHaveBeenCalledTimes(1);
			expect(notifications.info).toHaveBeenCalledWith('Auto-accepted 1 illustration proposal');
		});

		it('skips a note that disappears mid-run and completes the operation', async () => {
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			const files = [mockFile('notes/a.md'), mockFile('notes/b.md')];
			app.vault.getMarkdownFiles.mockReturnValue(files);
			app.vault.cachedRead.mockResolvedValue('word '.repeat(100));
			app.vault.read.mockRejectedValue(new Error('ENOENT'));
			app.vault.adapter.exists.mockResolvedValue(false);
			app.vault.getAbstractFileByPath.mockImplementation((path: string) => files.find((f) => f.path === path) ?? null);
			await module.scanVault('notes', true);
			expect(checkpointManager.completeItem).toHaveBeenCalledTimes(2);
			expect(checkpointManager.complete).toHaveBeenCalledTimes(1);
		});

		it('completes when a note disappears before its visuals are inserted', async () => {
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			autoAccept = true;
			settings.illustrate.mermaid = true;
			const file = mockFile('notes/a.md');
			app.vault.getMarkdownFiles.mockReturnValue([file]);
			app.vault.cachedRead.mockResolvedValue('word '.repeat(100));
			app.vault.getAbstractFileByPath.mockReturnValue(file);
			app.vault.process.mockRejectedValue(new Error('ENOENT'));
			app.vault.adapter.exists.mockResolvedValue(false);
			vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([
				{ kind: 'diagram', anchor: '## Lifecycle', caption: 'L', rationale: '', mermaid: 'flowchart TD\nA' },
			]);
			await module.scanVault('notes', true);
			expect(app.vault.process).toHaveBeenCalledTimes(1);
			expect(checkpointManager.completeItem).toHaveBeenCalledTimes(1);
			expect(checkpointManager.complete).toHaveBeenCalledTimes(1);
		});

		it('honors a declined confirmation', async () => {
			app.vault.getMarkdownFiles.mockReturnValue([mockFile('notes/a.md')]);
			notifications.confirm.mockResolvedValue(false);
			expect(await module.scanVault()).toBe(0);
			expect(checkpointManager.create).not.toHaveBeenCalled();
		});

		it('narrows to onlyFile', async () => {
			const files = [mockFile('notes/a.md'), mockFile('notes/b.md')];
			app.vault.getMarkdownFiles.mockReturnValue(files);
			app.vault.getAbstractFileByPath.mockImplementation((path: string) => files.find((f) => f.path === path) ?? null);
			vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([]);
			await module.scanVault('notes', true, files[1]);
			expect(checkpointManager.create).toHaveBeenCalledWith(expect.objectContaining({ items: [expect.objectContaining({ label: 'notes/b.md' })] }));
		});
	});

	it('resumes remaining checkpoint items and completes the checkpoint', async () => {
		app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
		vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([]);
		await module.resumeFromCheckpoint({
			id: 'cp1', module: 'illustrate', operationLabel: 'x', status: 'active', createdAt: '', updatedAt: '',
			completedItems: [], deferredTasks: [], metadata: {},
			remainingItems: [{ id: 'w1', label: 'notes/a.md', payload: { filePath: 'notes/a.md' } }],
		});
		expect(checkpointManager.completeItem).toHaveBeenCalledWith('cp1', 'w1');
		expect(checkpointManager.complete).toHaveBeenCalledWith('cp1');
	});

	it('settles the resume operation when checkpoint completion rejects (#577)', async () => {
		app.vault.getAbstractFileByPath.mockReturnValue(mockFile('notes/a.md'));
		vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([]);
		checkpointManager.complete.mockRejectedValueOnce(new Error('disk full'));
		await expect(module.resumeFromCheckpoint({
			id: 'cp1', module: 'illustrate', operationLabel: 'x', status: 'active', createdAt: '', updatedAt: '',
			completedItems: [], deferredTasks: [], metadata: {},
			remainingItems: [{ id: 'w1', label: 'notes/a.md', payload: { filePath: 'notes/a.md' } }],
		})).rejects.toThrow('disk full');
		expect(op.error).toHaveBeenCalledWith('Resume failed -- disk full');
	});

	it('settles the generate operation when checkpoint completion rejects after a scan (#577)', async () => {
		const files = [mockFile('notes/a.md')];
		app.vault.getMarkdownFiles.mockReturnValue(files);
		app.vault.getAbstractFileByPath.mockReturnValue(files[0]);
		vi.spyOn(NoteAnalyzer.prototype, 'analyze').mockResolvedValue([]);
		checkpointManager.complete.mockRejectedValueOnce(new Error('disk full'));
		await expect(module.scanVault('notes', true)).rejects.toThrow('disk full');
		expect(op.error).toHaveBeenCalledWith('Illustration generation failed -- disk full');
	});
});
