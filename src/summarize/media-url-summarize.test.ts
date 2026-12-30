import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { SummarizeModule, TranscribeUrlFn } from './index';
import { CommandRegistrar } from '../commands';
import { DEFAULT_SETTINGS } from '../settings';
import { TFile } from '../__mocks__/obsidian';
import { createMockCheckpointManager, makeModuleDeps } from '../__test-utils__/mock-factories';
import { fetchPageContent, getMarkdownFiles } from '../shared';
import { extractNoteProse, findSummarizeTargets } from './note-scanner';
import type { Plugin, TFile as ObsidianTFile } from 'obsidian';
import { NoteOperationQueue } from '../shared';
import type { NotificationManager, CheckpointManager } from '../shared';

interface MockCommand {
	id: string;
	name: string;
	editorCallback?: (editor: unknown, ctx: unknown) => unknown;
}

interface MockPlugin {
	app: {
		vault: {
			read: Mock<(file: unknown) => Promise<string>>;
			process: Mock<(file: unknown, fn: (data: string) => string) => Promise<string>>;
			create: ReturnType<typeof vi.fn>;
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
		};
		metadataCache: { getFileCache: ReturnType<typeof vi.fn> };
		workspace: { getActiveFile: ReturnType<typeof vi.fn> };
	};
	addCommand: Mock<(cmd: MockCommand) => void>;
	registerEvent: ReturnType<typeof vi.fn>;
}

const VIDEO_URL = 'https://www.youtube.com/watch?v=abc123';
const TRANSCRIPT = 'Welcome to the show, today we discuss transcript caching.';

const summarizeMock = vi.hoisted(() => vi.fn());

vi.mock('./summarizer', () => ({
	Summarizer: class MockSummarizer {
		summarize = summarizeMock;
	},
}));

vi.mock('./note-scanner', () => ({
	findSummarizeTargets: vi.fn().mockReturnValue([
		{ type: 'url', source: 'https://www.youtube.com/watch?v=abc123', line: 2, endLine: 2 },
	]),
	extractNoteProse: vi.fn().mockReturnValue(''),
	hasSummaryBelow: vi.fn().mockReturnValue(false),
}));

vi.mock('../shared', async () => ({
	...(await vi.importActual<typeof import('../shared/link-guard')>('../shared/link-guard')),
	...(await vi.importActual<typeof import('../shared/content-schemas')>('../shared/content-schemas')),
	...(await vi.importActual<typeof import('../shared/cache-notice')>('../shared/cache-notice')),
	...(await vi.importActual<typeof import('../shared/scan-scope')>('../shared/scan-scope')),
	...(await vi.importActual<typeof import('../shared/job-operations')>('../shared/job-operations')),
	...(await vi.importActual<typeof import('../shared/note-operation-queue')>('../shared/note-operation-queue')),
	...(await vi.importActual<typeof import('../shared/prose-reduction')>('../shared/prose-reduction')),
	...(await vi.importActual<typeof import('../shared/media-embed')>('../shared/media-embed')),
	...(await vi.importActual<typeof import('../shared/vanished-note')>('../shared/vanished-note')),
	settleOnThrow: (await vi.importActual<typeof import('../shared/notifications')>('../shared/notifications')).settleOnThrow,
	FolderPickerModal: vi.fn(),
	findAudioEmbeds: vi.fn().mockReturnValue([]),
	getMarkdownFiles: vi.fn().mockReturnValue([]),
	NotificationManager: vi.fn(),
	buildCallout: vi.fn((_t: string, title: string, content: string) => `> [!summary] ${title}\n> ${content}`),
	CALLOUT_TYPES: { transcription: 'synapse-transcription', summary: 'synapse-summary' },
	ENRICHMENT_START: '%% synapse-enrichment-start %%',
	ENRICHMENT_END: '%% synapse-enrichment-end %%',
	generateId: vi.fn().mockReturnValue('id-mock'),
	fireAndForget: vi.fn(),
	isPathExcluded: vi.fn().mockReturnValue(false),
	matchesExcludeTag: vi.fn().mockReturnValue(false),
	detectSchemaFor: vi.fn().mockReturnValue(null),
	isSupportedUrl: vi.fn((url: string) => url.includes('youtube.com')),
	detectPlatform: vi.fn().mockReturnValue({ platform: 'youtube' }),
	fetchPageContent: vi.fn().mockResolvedValue('<html>YouTube page shell</html>'),
	fetchTweetContent: vi.fn().mockResolvedValue(''),
	isRedditUrl: vi.fn().mockReturnValue(false),
	fetchRedditContent: vi.fn().mockResolvedValue(''),
	linkLoadError: (source: string, reason: string) => `Could not load content from ${source}: ${reason}`,
	CheckpointManager: class {
		create = vi.fn().mockResolvedValue({ id: 'cp-mock' });
		completeItem = vi.fn().mockResolvedValue(null);
		complete = vi.fn().mockResolvedValue([]);
		discard = vi.fn().mockResolvedValue(undefined);
		listIncomplete = vi.fn().mockResolvedValue([]);
	},
}));

function createMockNotifications() {
	const handle = {
		update: vi.fn(),
		progress: vi.fn(),
		finish: vi.fn(),
		error: vi.fn(),
		cancelled: false,
	};
	return {
		_handle: handle,
		startOperation: vi.fn().mockReturnValue(handle),
		info: vi.fn(),
		success: vi.fn(),
		error: vi.fn(),
		notifyError: vi.fn(),
		confirm: vi.fn().mockResolvedValue(true),
	};
}

describe('SummarizeModule media URLs (#488)', () => {
	let module: SummarizeModule;
	let mockPlugin: MockPlugin;
	let notifications: ReturnType<typeof createMockNotifications>;
	let settings: typeof DEFAULT_SETTINGS;
	let noteContent: string;

	function build(transcribeUrl?: TranscribeUrlFn, checkpoints = createMockCheckpointManager()): SummarizeModule {
		return new SummarizeModule(
			makeModuleDeps({
				plugin: mockPlugin as unknown as Plugin,
				getSettings: () => settings,
				notifications: notifications as unknown as NotificationManager,
				checkpointManager: checkpoints as unknown as CheckpointManager,
				registrar: new CommandRegistrar(
					mockPlugin as unknown as ConstructorParameters<typeof CommandRegistrar>[0],
				),
				noteQueue: new NoteOperationQueue(),
			}),
			transcribeUrl
		);
	}

	async function runSummarize(file = new TFile('notes/video.md')): Promise<void> {
		await module.onload();
		const cmd = mockPlugin.addCommand.mock.calls.find(
			(c) => c[0].id === 'summarize-current-note',
		)![0];
		await cmd.editorCallback?.({}, { file });
	}

	beforeEach(() => {
		vi.clearAllMocks();
		summarizeMock.mockReset().mockResolvedValue('A genuine content summary.');
		settings = structuredClone(DEFAULT_SETTINGS);
		settings.summarize.includeNoteContent = false;
		noteContent = `# Note\n\n${VIDEO_URL}\n`;
		vi.mocked(extractNoteProse).mockReturnValue('');
		vi.mocked(findSummarizeTargets).mockImplementation(() => [
			{ type: 'url', source: VIDEO_URL, line: 2, endLine: 2 },
		]);

		mockPlugin = {
			app: {
				vault: {
					read: vi.fn<(file: unknown) => Promise<string>>().mockImplementation(() => Promise.resolve(noteContent)),
					process: vi.fn(async (_file: unknown, fn: (data: string) => string) => {
						noteContent = fn(noteContent);
						return noteContent;
					}),
					create: vi.fn().mockResolvedValue(new TFile()),
					getAbstractFileByPath: vi.fn().mockReturnValue(null),
				},
				metadataCache: { getFileCache: vi.fn().mockReturnValue(null) },
				workspace: { getActiveFile: vi.fn().mockReturnValue(null) },
			},
			addCommand: vi.fn<(cmd: MockCommand) => void>(),
			registerEvent: vi.fn(),
		};
		notifications = createMockNotifications();
	});

	it('summarizes the transcript and never inserts transcript text into the note', async () => {
		module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT }));

		await runSummarize();

		expect(noteContent).toContain(`Summary of ${VIDEO_URL}`);
		expect(noteContent).toContain('A genuine content summary.');
		expect(noteContent).not.toContain(TRANSCRIPT);
		expect(noteContent).not.toContain('Transcription of');
		expect(fetchPageContent).not.toHaveBeenCalled();
	});

	it('inserts no summary and never fetches page HTML when transcription fails', async () => {
		module = build(vi.fn().mockRejectedValue(new Error('No transcription path available for the URL (captions: unavailable)')));

		await runSummarize();

		expect(fetchPageContent).not.toHaveBeenCalled();
		expect(mockPlugin.app.vault.process).not.toHaveBeenCalled();
		expect(noteContent).not.toContain('Summary of');
		expect(notifications.error).toHaveBeenCalledTimes(1);
		expect(notifications.error.mock.calls[0][0]).toMatch(/No transcription path available/);
	});

	it('treats a media URL with no transcription callback as failed rather than fetching the page', async () => {
		module = build(undefined);

		await runSummarize();

		expect(fetchPageContent).not.toHaveBeenCalled();
		expect(mockPlugin.app.vault.process).not.toHaveBeenCalled();
		expect(notifications.error).toHaveBeenCalledTimes(1);
	});

	it('skips the combined summary entirely when the media transcript is missing', async () => {
		settings.summarize.includeNoteContent = true;
		settings.summarize.combineSummaries = true;
		vi.mocked(extractNoteProse).mockReturnValue('My notes mention the video above.');
		const file = new TFile('notes/video.md') as unknown as ObsidianTFile;
		vi.mocked(getMarkdownFiles).mockReturnValue([file]);
		module = build(vi.fn().mockRejectedValue(new Error('captions unavailable')));

		await module.scanVault(undefined, true, file);

		expect(fetchPageContent).not.toHaveBeenCalled();
		expect(mockPlugin.app.vault.process).not.toHaveBeenCalled();
		expect(noteContent).not.toContain('Combined summary');
		expect(notifications.error).toHaveBeenCalledTimes(1);
	});

	it('combines the transcript with note prose when transcription succeeds', async () => {
		settings.summarize.includeNoteContent = true;
		settings.summarize.combineSummaries = true;
		vi.mocked(extractNoteProse).mockReturnValue('My notes mention the video above.');
		const file = new TFile('notes/video.md') as unknown as ObsidianTFile;
		vi.mocked(getMarkdownFiles).mockReturnValue([file]);
		module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT }));

		await module.scanVault(undefined, true, file);

		expect(noteContent).toContain('Combined summary (2 items)');
		expect(noteContent).not.toContain(TRANSCRIPT);
		expect(notifications.error).not.toHaveBeenCalled();
	});

	describe('a note that fails mid-scan', () => {
		const settle = async (exists: boolean) => {
			const files = ['notes/a.md', 'notes/b.md'].map((path) => new TFile(path) as unknown as ObsidianTFile);
			vi.mocked(getMarkdownFiles).mockReturnValue(files);
			const checkpoints = createMockCheckpointManager();
			(mockPlugin.app.vault as unknown as { adapter: unknown }).adapter = { exists: vi.fn().mockResolvedValue(exists) };
			module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT }), checkpoints);
			let failedOnce = false;
			const read = mockPlugin.app.vault.read.getMockImplementation()!;
			mockPlugin.app.vault.read.mockImplementation(async (file) => {
				const { path } = file as ObsidianTFile;
				if (path === 'notes/a.md' && checkpoints.create.mock.calls.length > 0 && !failedOnce) {
					failedOnce = true;
					throw new Error('ENOENT: no such file or directory');
				}
				return read(file);
			});
			await module.scanVault(undefined, true);
			return checkpoints;
		};

		it('is skipped when it is gone, and the operation completes', async () => {
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			const checkpoints = await settle(false);
			expect(checkpoints.complete).toHaveBeenCalledTimes(1);
			expect(checkpoints.completeItem).toHaveBeenCalledTimes(2);
			expect(notifications._handle.error).not.toHaveBeenCalled();
		});

		it('settles the toast and stays resumable when the note is still there', async () => {
			const checkpoints = await settle(true);
			expect(checkpoints.complete).not.toHaveBeenCalled();
			expect(notifications._handle.error).toHaveBeenCalledWith(expect.stringContaining('Summarization failed'));
		});
	});

	it('settles the toast when the checkpoint cannot be written', async () => {
		const file = new TFile('notes/video.md') as unknown as ObsidianTFile;
		vi.mocked(getMarkdownFiles).mockReturnValue([file]);
		const checkpoints = createMockCheckpointManager();
		checkpoints.create.mockRejectedValue(new Error('disk full'));
		module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT }), checkpoints);
		await expect(module.scanVault(undefined, true)).rejects.toThrow('disk full');
		expect(notifications._handle.error).toHaveBeenCalledWith('Summarization failed -- disk full');
	});

	describe('downloaded media embeds (#561)', () => {
		const VAULT_PATH = 'Media/2026-07-14-video.mp4';
		const EMBED = '![[2026-07-14-video.mp4]]';
		const countEmbeds = (): number => noteContent.split(EMBED).length - 1;

		it('embeds the downloaded video directly above the summary callout', async () => {
			settings.video.embedInNote = true;
			module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT, videoVaultPath: VAULT_PATH }));

			await runSummarize();

			expect(countEmbeds()).toBe(1);
			expect(noteContent.indexOf(EMBED)).toBeGreaterThan(noteContent.indexOf(VIDEO_URL));
			expect(noteContent.indexOf(EMBED)).toBeLessThan(noteContent.indexOf(`Summary of ${VIDEO_URL}`));
		});

		it('inserts only the callout when video.embedInNote is off', async () => {
			settings.video.embedInNote = false;
			module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT, videoVaultPath: VAULT_PATH }));

			await runSummarize();

			expect(noteContent).not.toContain('![[');
			expect(noteContent).toContain(`Summary of ${VIDEO_URL}`);
		});

		it('never duplicates an embed the note already carries', async () => {
			settings.video.embedInNote = true;
			noteContent = `# Note\n\n${VIDEO_URL}\n\n${EMBED}\n\n> [!quote|synapse-transcription]- Transcription of ${VIDEO_URL}\n> ${TRANSCRIPT}\n`;
			module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT, videoVaultPath: VAULT_PATH, cached: true }));

			await runSummarize();

			expect(countEmbeds()).toBe(1);
			expect(noteContent).toContain(`Summary of ${VIDEO_URL}`);
		});

		it('embeds each downloaded source once above the combined callout', async () => {
			settings.video.embedInNote = true;
			settings.summarize.includeNoteContent = true;
			settings.summarize.combineSummaries = true;
			vi.mocked(extractNoteProse).mockReturnValue('My notes mention the video above.');
			const file = new TFile('notes/video.md') as unknown as ObsidianTFile;
			vi.mocked(getMarkdownFiles).mockReturnValue([file]);
			module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT, videoVaultPath: VAULT_PATH }));

			await module.scanVault(undefined, true, file);

			expect(countEmbeds()).toBe(1);
			expect(noteContent.indexOf(EMBED)).toBeLessThan(noteContent.indexOf('Combined summary (2 items)'));
		});
	});

	describe('cache reporting (#527)', () => {
		const TRANSCRIPT_NOTE = 'used a cached transcript ("Fetch a fresh transcript" in Transcribe media replaces it)';
		const replaySummary = (...args: unknown[]): Promise<string> => {
			(args[4] as { onCacheHit?: () => void } | undefined)?.onCacheHit?.();
			return Promise.resolve('A replayed summary.');
		};

		it('keeps the plain finish message for a fresh transcript and a fresh summary', async () => {
			module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT }));

			await runSummarize();

			expect(notifications._handle.finish).toHaveBeenCalledWith('Done -- 1 inline');
		});

		it('says the transcript was cached when a fresh summary is built on it', async () => {
			module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT, cached: true }));

			await runSummarize();

			expect(notifications._handle.finish).toHaveBeenCalledWith(`Done -- 1 inline — ${TRANSCRIPT_NOTE}`);
		});

		it('says the summary was a cached AI response', async () => {
			summarizeMock.mockImplementation(replaySummary);
			module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT }));

			await runSummarize();

			expect(notifications._handle.finish).toHaveBeenCalledWith('Done -- 1 inline — used a cached AI response');
		});

		it('reports a replayed transcript post-processing pass as a cached AI response', async () => {
			module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT, aiCached: true }));

			await runSummarize();

			expect(notifications._handle.finish).toHaveBeenCalledWith('Done -- 1 inline — used a cached AI response');
		});

		it('folds a cached source into the combined summary finish message', async () => {
			settings.summarize.includeNoteContent = true;
			settings.summarize.combineSummaries = true;
			vi.mocked(extractNoteProse).mockReturnValue('My notes mention the video above.');
			const file = new TFile('notes/video.md') as unknown as ObsidianTFile;
			vi.mocked(getMarkdownFiles).mockReturnValue([file]);
			module = build(vi.fn().mockResolvedValue({ text: TRANSCRIPT, cached: true }));

			await module.scanVault(undefined, true, file);

			expect(notifications._handle.finish).toHaveBeenLastCalledWith(`Done -- 1 inline summaries — ${TRANSCRIPT_NOTE}`);
		});

		it('aggregates a batch into one line instead of one notice per item', async () => {
			settings.summarize.combineSummaries = false;
			const second = 'https://www.youtube.com/watch?v=def456';
			noteContent = `# Note\n\n${VIDEO_URL}\n${second}\n`;
			vi.mocked(findSummarizeTargets).mockImplementation(() => [
				{ type: 'url', source: VIDEO_URL, line: 2, endLine: 2 },
				{ type: 'url', source: second, line: 3, endLine: 3 },
			]);
			const file = new TFile('notes/video.md') as unknown as ObsidianTFile;
			vi.mocked(getMarkdownFiles).mockReturnValue([file]);
			module = build(vi.fn((url: string) => Promise.resolve({ text: TRANSCRIPT, cached: url === second })));

			await module.scanVault(undefined, true, file);

			expect(notifications._handle.finish).toHaveBeenLastCalledWith('Done -- 2 inline summaries — 1 of 2 summaries served from cache');
			expect(notifications.info).not.toHaveBeenCalled();
		});
	});
});
