import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { OrganizeStore } from './organize-store';
import { OrganizeProposal, OrganizeSnapshot } from './types';
import { DEFAULT_SETTINGS } from '../settings';
import type { App } from 'obsidian';

/** Spy-backed stand-in for the Vault adapter surface the store reads/writes through. */
interface MockAdapter {
	read: Mock<(path: string) => Promise<string>>;
	write: Mock<(path: string, data: string) => Promise<void>>;
	exists: Mock<(path: string) => Promise<boolean>>;
	remove: Mock<(path: string) => Promise<void>>;
	list: Mock<(path: string) => Promise<{ files: string[]; folders: string[] }>>;
}

function makeProposal(overrides: Partial<OrganizeProposal> = {}): OrganizeProposal {
	return {
		id: 'test-id-12345678',
		sourceNotePath: 'inbox/test.md',
		proposedDirectory: 'machine-learning',
		proposalKind: 'new-directory',
		reasoning: 'Note is about machine learning',
		createdAt: '2026-03-16T00:00:00.000Z',
		status: 'pending',
		...overrides,
	};
}

function makeSnapshot(overrides: Partial<OrganizeSnapshot> = {}): OrganizeSnapshot {
	return {
		id: 'snap-12345678',
		currentPath: 'machine-learning/test.md',
		originalPath: 'inbox/test.md',
		movedAt: '2026-03-16T00:00:00.000Z',
		...overrides,
	};
}

describe('OrganizeStore', () => {
	let store: OrganizeStore;
	let mockAdapter: MockAdapter;

	beforeEach(() => {
		mockAdapter = {
			read: vi.fn(),
			write: vi.fn().mockResolvedValue(undefined),
			exists: vi.fn().mockResolvedValue(true),
			remove: vi.fn().mockResolvedValue(undefined),
			list: vi.fn().mockResolvedValue({ files: [], folders: [] }),
		};

		const app = {
			vault: {
				adapter: mockAdapter,
				createFolder: vi.fn().mockResolvedValue(undefined),
				getAbstractFileByPath: vi.fn().mockReturnValue(null),
			},
		} as unknown as App;

		const getSettings = () => structuredClone(DEFAULT_SETTINGS);
		store = new OrganizeStore(app, getSettings);
	});

	// ── Proposals ──

	describe('proposal CRUD', () => {
		it('reads a proposal file written before proposalKind existed as a new-directory proposal', async () => {
			const { proposalKind: _omitted, ...legacy } = makeProposal({ id: 'legacy-1' });
			mockAdapter.list.mockResolvedValue({ files: ['.synapse/organize/proposals/legacy.json'], folders: [] });
			mockAdapter.read.mockResolvedValue(JSON.stringify(legacy));

			const loaded = await store.loadProposal('legacy-1');

			expect(loaded).toEqual({ ...legacy, proposalKind: 'new-directory' });
			expect((await store.loadAllProposals())[0].proposalKind).toBe('new-directory');
		});

		it('keeps a stored move proposal\'s kind and lane', async () => {
			const move = makeProposal({ id: 'move-1', proposalKind: 'move', lane: 'system-one' });
			mockAdapter.list.mockResolvedValue({ files: ['.synapse/organize/proposals/move.json'], folders: [] });
			mockAdapter.read.mockResolvedValue(JSON.stringify(move));

			expect(await store.loadProposal('move-1')).toEqual(move);
		});

		it('saves a proposal as JSON', async () => {
			const proposal = makeProposal();
			await store.saveProposal(proposal);

			expect(mockAdapter.write).toHaveBeenCalledOnce();
			const [path, content] = mockAdapter.write.mock.calls[0];
			expect(path).toContain('organize-');
			expect(path.endsWith('.json')).toBe(true);
			expect(JSON.parse(content)).toEqual(proposal);
		});

		it('loads a proposal by id', async () => {
			const proposal = makeProposal({ id: 'find-me-123' });
			mockAdapter.list.mockResolvedValue({
				files: ['.synapse/organize/proposals/test.json'],
				folders: [],
			});
			mockAdapter.read.mockResolvedValue(JSON.stringify(proposal));

			const loaded = await store.loadProposal('find-me-123');
			expect(loaded).toEqual(proposal);
		});

		it('returns null for missing proposal', async () => {
			mockAdapter.list.mockResolvedValue({ files: [], folders: [] });
			const loaded = await store.loadProposal('nonexistent');
			expect(loaded).toBeNull();
		});

		it('loads only pending proposals', async () => {
			const pending = makeProposal({ id: 'p1', status: 'pending' });
			const accepted = makeProposal({ id: 'p2', status: 'accepted' });

			mockAdapter.list.mockResolvedValue({
				files: ['a.json', 'b.json'],
				folders: [],
			});
			mockAdapter.read
				.mockResolvedValueOnce(JSON.stringify(pending))
				.mockResolvedValueOnce(JSON.stringify(accepted));

			const result = await store.loadPendingProposals();
			expect(result).toHaveLength(1);
			expect(result[0].id).toBe('p1');
		});

		it('updates proposal status', async () => {
			const proposal = makeProposal({ id: 'update-me' });
			mockAdapter.list.mockResolvedValue({
				files: ['a.json'],
				folders: [],
			});
			mockAdapter.read.mockResolvedValue(JSON.stringify(proposal));

			await store.updateProposalStatus('update-me', 'accepted');

			expect(mockAdapter.write).toHaveBeenCalled();
			const written = JSON.parse(mockAdapter.write.mock.calls[0][1]) as OrganizeProposal;
			expect(written.status).toBe('accepted');
		});

		it('deletes a proposal by id', async () => {
			const proposal = makeProposal({ id: 'delete-me' });
			mockAdapter.list.mockResolvedValue({
				files: ['.synapse/organize/proposals/test.json'],
				folders: [],
			});
			mockAdapter.read.mockResolvedValue(JSON.stringify(proposal));

			await store.deleteProposal('delete-me');
			expect(mockAdapter.remove).toHaveBeenCalledOnce();
		});

		it('handles empty folder gracefully', async () => {
			mockAdapter.exists.mockResolvedValue(false);
			const result = await store.loadAllProposals();
			expect(result).toEqual([]);
		});
	});

	// ── Snapshots ──

	describe('snapshot CRUD', () => {
		it('saves a snapshot', async () => {
			const snapshot = makeSnapshot();
			await store.saveSnapshot(snapshot);

			expect(mockAdapter.write).toHaveBeenCalledOnce();
			const [path, content] = mockAdapter.write.mock.calls[0];
			expect(path).toContain('.json');
			expect(JSON.parse(content)).toEqual(snapshot);
		});

		it('loads a snapshot by current path', async () => {
			const snapshot = makeSnapshot();
			mockAdapter.exists.mockResolvedValue(true);
			mockAdapter.read.mockResolvedValue(JSON.stringify(snapshot));

			const loaded = await store.loadSnapshot('machine-learning/test.md');
			expect(loaded).toEqual(snapshot);
		});

		it('returns null when no snapshot exists', async () => {
			mockAdapter.exists.mockResolvedValue(false);
			const loaded = await store.loadSnapshot('nonexistent/path.md');
			expect(loaded).toBeNull();
		});

		it('removes a snapshot', async () => {
			mockAdapter.exists.mockResolvedValue(true);
			await store.removeSnapshot('machine-learning/test.md');
			expect(mockAdapter.remove).toHaveBeenCalledOnce();
		});

		it('handles remove when snapshot does not exist', async () => {
			mockAdapter.exists.mockResolvedValue(false);
			// Should not throw
			await store.removeSnapshot('nonexistent/path.md');
			expect(mockAdapter.remove).not.toHaveBeenCalled();
		});
	});

	describe('followRename', () => {
		const folder = '.synapse/organize/proposals';
		let files: Map<string, string>;

		beforeEach(() => {
			files = new Map();
			mockAdapter.list.mockImplementation(async () => ({ files: [...files.keys()], folders: [] }));
			mockAdapter.read.mockImplementation(async (path) => files.get(path) ?? '');
			mockAdapter.write.mockImplementation(async (path, data) => { files.set(path, data); });
			mockAdapter.remove.mockImplementation(async (path) => { files.delete(path); });
		});

		const saved = () => [...files.values()].map((v) => JSON.parse(v) as OrganizeProposal);

		it('points a pending proposal at the moved note, leaving one file', async () => {
			await store.saveProposal(makeProposal());
			expect(await store.followRename('inbox/test.md', 'done/test.md', new Set())).toBe(true);
			expect(saved()).toEqual([makeProposal({ sourceNotePath: 'done/test.md' })]);
			expect([...files.keys()]).toEqual([`${folder}/done-test-organize-testid.json`]);
		});

		it('follows a renamed parent folder but not a sibling sharing its prefix', async () => {
			await store.saveProposal(makeProposal({ id: 'aaaaaaaa', sourceNotePath: 'inbox/sub/a.md' }));
			await store.saveProposal(makeProposal({ id: 'bbbbbbbb', sourceNotePath: 'inbox-old/b.md' }));
			expect(await store.followRename('inbox', 'capture', new Set())).toBe(true);
			expect(saved().map((p) => p.sourceNotePath).sort()).toEqual(['capture/sub/a.md', 'inbox-old/b.md']);
		});

		it('settles a proposal whose note was moved into the proposed folder by hand', async () => {
			await store.saveProposal(makeProposal());
			await store.followRename('inbox/test.md', 'machine-learning/test.md', new Set());
			expect(saved()).toEqual([makeProposal({ status: 'accepted' })]);
		});

		it('leaves settled and skipped proposals alone', async () => {
			await store.saveProposal(makeProposal({ id: 'aaaaaaaa', status: 'rejected' }));
			await store.saveProposal(makeProposal({ id: 'bbbbbbbb' }));
			expect(await store.followRename('inbox/test.md', 'done/test.md', new Set(['bbbbbbbb']))).toBe(false);
			expect(saved().map((p) => p.sourceNotePath)).toEqual(['inbox/test.md', 'inbox/test.md']);
		});

		it('keeps the proposal through a case-only rename on a case-insensitive disk', async () => {
			const real = (path: string) => [...files.keys()].find((k) => k.toLowerCase() === path.toLowerCase()) ?? path;
			mockAdapter.write.mockImplementation(async (path, data) => { files.set(real(path), data); });
			mockAdapter.remove.mockImplementation(async (path) => { files.delete(real(path)); });
			await store.saveProposal(makeProposal());
			await store.followRename('inbox/test.md', 'inbox/Test.md', new Set());
			expect(saved()).toEqual([makeProposal({ sourceNotePath: 'inbox/Test.md' })]);
		});
	});
});
