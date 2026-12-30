import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ElaborationModule } from './index';
import { CommandRegistrar } from '../commands';
import { DEFAULT_SETTINGS, SynapseSettings } from '../settings';
import { NotificationManager, NoteOperationQueue } from '../shared';
import { mockFile, createMockCheckpointManager, makeModuleDeps } from '../__test-utils__/mock-factories';
import type { TFile } from 'obsidian';

// The proposer uses AIClient under the hood; stub it so no network is hit.
const sharedCompleteMock = vi
	.fn<(...args: unknown[]) => Promise<string>>()
	.mockResolvedValue('AI-generated elaboration content');
vi.mock('../shared/ai-client', () => ({
	AIClient: class MockAIClient {
		constructor(_getSettings: unknown) {}
		complete(...args: unknown[]) {
			return sharedCompleteMock(...args);
		}
	},
}));

/**
 * A minimal in-memory vault adapter so ProposalStore.save → load/loadPending
 * round-trips through real JSON, letting us assert the persisted status of a
 * proposal after a scan (pending vs accepted).
 */
function createMemoryAdapter() {
	const files = new Map<string, string>();
	return {
		_files: files,
		read: vi.fn(async (path: string) => {
			if (!files.has(path)) throw new Error(`ENOENT: ${path}`);
			return files.get(path)!;
		}),
		write: vi.fn(async (path: string, content: string) => {
			files.set(path, content);
		}),
		exists: vi.fn(async (path: string) => {
			// Folder exists if any file lives under it, plus the note itself.
			if (files.has(path)) return true;
			for (const key of files.keys()) {
				if (key.startsWith(path + '/')) return true;
			}
			return false;
		}),
		remove: vi.fn(async (path: string) => {
			files.delete(path);
		}),
		list: vi.fn(async (folder: string) => {
			const out: string[] = [];
			for (const key of files.keys()) {
				if (key.startsWith(folder + '/')) out.push(key);
			}
			return { files: out, folders: [] };
		}),
		mkdir: vi.fn(async () => undefined),
	};
}

function createMockPlugin(noteContent: string, adapter: ReturnType<typeof createMemoryAdapter>) {
	const noteFile = mockFile('notes/topic.md');
	const read = vi.fn<(file: TFile) => Promise<string>>().mockResolvedValue(noteContent);
	const vault = {
		read,
		cachedRead: vi.fn().mockResolvedValue(noteContent),
		modify: vi.fn().mockResolvedValue(undefined),
		// Atomic read -> transform -> write; the callback's return value is the
		// written content (mirrors Obsidian's Vault.process).
		process: vi.fn(async (file: TFile, fn: (data: string) => string) =>
			fn(await read(file))
		),
		create: vi.fn(),
		createFolder: vi.fn().mockResolvedValue(undefined),
		getAbstractFileByPath: vi.fn((path: string) =>
			path === 'notes/topic.md' ? noteFile : null
		),
		getMarkdownFiles: vi.fn().mockReturnValue([]),
		adapter,
	};
	const metadataCache = {
		getFileCache: vi.fn().mockReturnValue(null),
		getCache: vi.fn().mockReturnValue(null),
		getFirstLinkpathDest: vi.fn().mockReturnValue(null),
	};
	const workspace = {
		getLeavesOfType: vi.fn().mockReturnValue([]),
		getRightLeaf: vi.fn().mockReturnValue(null),
		revealLeaf: vi.fn(),
		getActiveFile: vi.fn().mockReturnValue(null),
	};
	return {
		app: { vault, metadataCache, workspace },
		addCommand: vi.fn(),
		addRibbonIcon: vi.fn(),
		addSettingTab: vi.fn(),
		registerView: vi.fn(),
		registerEvent: vi.fn(),
		loadData: vi.fn().mockResolvedValue(null),
		saveData: vi.fn().mockResolvedValue(undefined),
	};
}

describe('ElaborationModule auto-accept (#228)', () => {
	let adapter: ReturnType<typeof createMemoryAdapter>;
	let mockPlugin: ReturnType<typeof createMockPlugin>;
	let settings: SynapseSettings;
	let notifications: NotificationManager;

	const longContent = '# Topic\n\n' + 'A fully written note with plenty of content. '.repeat(20);

	beforeEach(() => {
		sharedCompleteMock.mockClear();
		adapter = createMemoryAdapter();
		settings = structuredClone(DEFAULT_SETTINGS);
		mockPlugin = createMockPlugin(longContent, adapter);
		notifications = new NotificationManager();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	function build(shouldAutoAccept: () => boolean, checkpointManager = createMockCheckpointManager()): ElaborationModule {
		return new ElaborationModule(
			makeModuleDeps({
				plugin: mockPlugin as never,
				getSettings: () => settings,
				notifications,
				checkpointManager: checkpointManager as never,
				registrar: new CommandRegistrar(mockPlugin),
				noteQueue: new NoteOperationQueue(),
			}),
			shouldAutoAccept
		);
	}

	it('auto-accepts a freshly generated proposal when the flag is on', async () => {
		settings.autoAccept.elaboration = true;
		const mod = build(() => settings.autoAccept.elaboration);

		await mod.scanNote(mockFile('notes/topic.md') as never);

		// No pending proposals remain — the generated one was accepted.
		const pending = await mod.getPendingProposals();
		expect(pending).toHaveLength(0);

		// The note was modified (the body was rewritten on accept).
		expect(mockPlugin.app.vault.process).toHaveBeenCalledTimes(1);
	});

	it('leaves the proposal pending when the flag is off', async () => {
		settings.autoAccept.elaboration = false;
		const mod = build(() => settings.autoAccept.elaboration);

		await mod.scanNote(mockFile('notes/topic.md') as never);

		const pending = await mod.getPendingProposals();
		expect(pending).toHaveLength(1);
		expect(pending[0].status).toBe('pending');

		// The note is untouched while the proposal awaits review.
		expect(mockPlugin.app.vault.process).not.toHaveBeenCalled();
	});

	it('reads the flag live, so toggling after construction takes effect', async () => {
		// Flag starts off; module reads it live via the accessor.
		settings.autoAccept.elaboration = false;
		const mod = build(() => settings.autoAccept.elaboration);

		// Flip it on before scanning — no reconstruction.
		settings.autoAccept.elaboration = true;
		await mod.scanNote(mockFile('notes/topic.md') as never);

		expect(await mod.getPendingProposals()).toHaveLength(0);
	});

	it('fires the onProposalAccepted chain hook on auto-accept', async () => {
		settings.autoAccept.elaboration = true;
		const mod = build(() => settings.autoAccept.elaboration);
		const chained = vi.fn();
		mod.onProposalAccepted = chained;

		await mod.scanNote(mockFile('notes/topic.md') as never);

		expect(chained).toHaveBeenCalledWith('notes/topic.md', { sourceUrls: expect.any(Array) as string[], producedRegion: { kind: 'whole-note' } });
	});

	it('tags its op with a public-API job and passes the job\'s AI options to the generating call (#626)', async () => {
		const mod = build(() => false);
		const beforeCall = vi.fn();

		await mod.scanNote(mockFile('notes/topic.md') as never, true, { jobId: 'j1', ai: { beforeCall } });

		const opts = sharedCompleteMock.mock.calls[0][2] as { beforeCall?: () => void };
		opts.beforeCall?.();
		expect(beforeCall).toHaveBeenCalledTimes(1);
		expect(notifications.jobOps.list('j1').map((op) => op.id)).toEqual(['scan-notes/topic.md@job:j1']);
		expect(await mod.getPendingProposals()).toHaveLength(1);
	});

	it('a resumed scan completes when a note disappears before it is checked', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		mockPlugin.app.vault.read.mockRejectedValue(new Error('ENOENT'));
		mockPlugin.app.vault.cachedRead.mockRejectedValue(new Error('ENOENT'));
		const checkpointManager = createMockCheckpointManager();
		const mod = build(() => false, checkpointManager);
		await mod.onload();

		await mod.resumeFromCheckpoint({ id: 'cp', remainingItems: [{ id: 'p', label: '', payload: { notePath: 'notes/topic.md' } }] } as never);

		expect(checkpointManager.complete).toHaveBeenCalledTimes(1);
	});
});
