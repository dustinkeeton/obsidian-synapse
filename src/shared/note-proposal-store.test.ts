import { beforeEach, describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import { isNoteProposal, NoteProposalStore, proposalFileStem, type NoteProposal } from './note-proposal-store';

const FOLDER = '.synapse/things';

class ThingStore extends NoteProposalStore<NoteProposal> {
	constructor(app: App) {
		super(app, isNoteProposal);
	}

	protected get folderPath(): string {
		return FOLDER;
	}

	protected fileName(p: NoteProposal): string {
		return `${proposalFileStem(p.sourceNotePath)}-thing-${p.id}.json`;
	}

	setStatus(id: string, status: string): Promise<void> {
		return this.patch(id, { status });
	}
}

describe('NoteProposalStore', () => {
	let files: Map<string, string>;
	let reads: string[];
	let lists: number;
	let failWrites: boolean;
	let store: ThingStore;
	/** Maps a path to the stored key; replaced to imitate a case-insensitive disk. */
	let key: (path: string) => string;

	beforeEach(() => {
		files = new Map();
		reads = [];
		lists = 0;
		failWrites = false;
		key = (path) => path;
		const adapter = {
			exists: async () => true,
			list: async () => { lists++; return { files: [...files.keys()], folders: [] }; },
			read: async (path: string) => { reads.push(path); return files.get(key(path)) ?? ''; },
			write: async (path: string, data: string) => {
				if (failWrites) throw new Error('disk full');
				files.set(key(path), data);
			},
			remove: async (path: string) => { files.delete(key(path)); },
		};
		store = new ThingStore({ vault: { adapter, getAbstractFileByPath: () => ({}) } } as unknown as App);
	});

	const thing = (id: string, sourceNotePath: string, status = 'pending'): NoteProposal => ({ id, sourceNotePath, status });
	const paths = async () => Object.fromEntries((await store.loadAll()).map((p) => [p.id, p.sourceNotePath]));

	it('moves a pending proposal with its note and leaves one file', async () => {
		await store.save(thing('a', 'Inbox/Note.md'));
		expect(await store.followRename('Inbox/Note.md', 'Done/Note.md')).toBe(true);
		expect(await store.loadForNote('Done/Note.md')).toEqual([thing('a', 'Done/Note.md')]);
		expect([...files.keys()]).toEqual([`${FOLDER}/Done-Note-thing-a.json`]);
	});

	it('follows a renamed folder but not a sibling sharing its prefix', async () => {
		await store.save(thing('a', 'Inbox/Sub/A.md'));
		await store.save(thing('b', 'Inbox-old/B.md'));
		expect(await store.followRename('Inbox', 'Capture')).toBe(true);
		expect(await paths()).toEqual({ a: 'Capture/Sub/A.md', b: 'Inbox-old/B.md' });
	});

	it('leaves settled proposals alone and reads no unrelated file', async () => {
		await store.save(thing('a', 'Inbox/Note.md', 'rejected'));
		await store.save(thing('b', 'Other/Note.md'));
		expect(await store.followRename('Inbox/Note.md', 'Done/Note.md')).toBe(false);
		expect(reads).toEqual([`${FOLDER}/Inbox-Note-thing-a.json`]);
	});

	it('applies renames reported together in order, in one pass', async () => {
		await store.save(thing('a', 'Inbox/A.md'));
		const results = await Promise.all([
			store.followRename('Inbox/A.md', 'Inbox/B.md'),
			store.followRename('Inbox', 'Done'),
			store.followRename('Inbox/B.md', 'Done/B.md'),
		]);
		expect(results).toEqual([true, false, false]);
		expect(lists).toBe(1);
		expect(await paths()).toEqual({ a: 'Done/B.md' });
	});

	it('makes a load wait for a rename already reported', async () => {
		await store.save(thing('a', 'Inbox/Note.md'));
		void store.followRename('Inbox/Note.md', 'Done/Note.md');
		expect((await store.load('a'))?.sourceNotePath).toBe('Done/Note.md');
	});

	it('never brings the old file back when a status change meets a rename', async () => {
		await store.save(thing('a', 'Inbox/Note.md'));
		await Promise.all([store.followRename('Inbox/Note.md', 'Done/Note.md'), store.setStatus('a', 'accepted')]);
		expect(await store.loadAll()).toEqual([thing('a', 'Done/Note.md', 'accepted')]);
	});

	it('keeps the proposal through a case-only rename on a case-insensitive disk', async () => {
		key = (path) => [...files.keys()].find((k) => k.toLowerCase() === path.toLowerCase()) ?? path;
		await store.save(thing('a', 'Inbox/note.md'));
		await store.followRename('Inbox/note.md', 'Inbox/Note.md');
		expect(await paths()).toEqual({ a: 'Inbox/Note.md' });
	});

	it('keeps working after a failed write', async () => {
		await store.save(thing('a', 'Inbox/Note.md'));
		failWrites = true;
		await expect(store.setStatus('a', 'accepted')).rejects.toThrow('disk full');
		failWrites = false;
		expect(await store.followRename('Inbox/Note.md', 'Done/Note.md')).toBe(true);
	});
});
