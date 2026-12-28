import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Plugin } from 'obsidian';
import { TFile, TFolder } from '../__mocks__/obsidian';
import { createMockCheckpointManager, makeModuleDeps } from '../__test-utils__/mock-factories';
import { DEFAULT_SETTINGS } from '../settings';
import type { SynapseSettings } from '../settings';
import { NoteOperationQueue } from '../shared';
import { proposalContentKey } from '../elaboration/proposer';
import { titleContentKey } from '../title/content-key';
import { constructFeatureModules, followRenameInModules } from './registry';
import type { FeatureModules } from './registry';

const OLD = 'Inbox/Stub.md';
const NEW = 'Done/Stub.md';
const BODY = 'Alpha topic here.\n';
const REASONS = [{ type: 'short-note' as const, wordCount: 3 }];

/** Real modules over an in-memory vault. None is loaded: disabled features still list their proposals. */
describe('pending proposals after their note moves (#654)', () => {
	let settings: SynapseSettings;
	let notes: Map<string, { file: TFile; content: string }>;
	let records: Map<string, string>;
	let modules: FeatureModules;

	const addNote = (path: string, content: string) => {
		const file = new TFile(path);
		file.parent = new TFolder(path.slice(0, path.lastIndexOf('/')));
		notes.set(path, { file, content });
	};
	const contentOf = (path: string) => notes.get(path)?.content;
	const rename = (oldPath: string, newPath: string) => {
		const note = notes.get(oldPath)!;
		notes.delete(oldPath);
		addNote(newPath, note.content);
		followRenameInModules(modules, oldPath, newPath);
	};
	const seed = (folder: string, name: string, proposal: object) => {
		records.set(`${folder}/${name}`, JSON.stringify({ id: 'p1', sourceNotePath: OLD, createdAt: '2026-01-01T00:00:00.000Z', status: 'pending', ...proposal }));
	};

	beforeEach(() => {
		settings = structuredClone(DEFAULT_SETTINGS);
		notes = new Map();
		records = new Map();
		const read = async (file: { path: string }) => contentOf(file.path) ?? '';
		const vault = {
			adapter: {
				exists: async (path: string) => records.has(path) || [...records.keys()].some((k) => k.startsWith(`${path}/`)),
				list: async (folder: string) => ({ files: [...records.keys()].filter((k) => k.startsWith(`${folder}/`)), folders: [] }),
				read: async (path: string) => records.get(path) ?? '',
				write: async (path: string, data: string) => { records.set(path, data); },
				remove: async (path: string) => { records.delete(path); },
			},
			createFolder: vi.fn().mockResolvedValue(undefined),
			getAbstractFileByPath: (path: string) => notes.get(path)?.file ?? null,
			getMarkdownFiles: () => [...notes.values()].map((n) => n.file),
			read,
			cachedRead: read,
			process: async (file: { path: string }, fn: (data: string) => string) => {
				const note = notes.get(file.path)!;
				note.content = fn(note.content);
				return note.content;
			},
			rename: async (file: { path: string }, newPath: string) => rename(file.path, newPath),
		};
		const metadataCache = {
			getFileCache: () => null,
			getFirstLinkpathDest: (link: string) => [...notes.values()].find((n) => n.file.basename === link || n.file.path === `${link}.md`)?.file ?? null,
			on: vi.fn(),
		};
		modules = constructFeatureModules(makeModuleDeps({
			plugin: { app: { vault, metadataCache } } as unknown as Plugin,
			getSettings: () => settings,
			notifications: { info: vi.fn(), success: vi.fn(), notifyError: vi.fn(), trackInProgress: () => () => {} } as never,
			checkpointManager: createMockCheckpointManager() as never,
			registrar: { register: vi.fn() } as never,
			noteQueue: new NoteOperationQueue(),
		}), { transcribeUrl: vi.fn(), intake: { fireOnFile: vi.fn(), transcribeUrlToNote: vi.fn() } });
		addNote(OLD, BODY);
	});

	const seedElaboration = () => seed('.synapse/proposals', 'Inbox-Stub-p1.json', {
		contentKey: proposalContentKey(OLD, BODY, REASONS, settings),
		detectionReasons: REASONS, originalContent: BODY, proposedAdditions: 'Rewritten body.', insertionPoint: 'replace',
	});
	const seedTitle = (overrides: object = {}) => seed('.synapse/title-proposals', 'Inbox-Stub-title-p1.json', {
		currentTitle: 'Stub', proposedTitle: 'Alpha', trigger: 'content-mismatch', reasoning: 'r',
		contentKey: titleContentKey(OLD, BODY, 'Stub', 'content-mismatch', settings), ...overrides,
	});
	const seedRem = (overrides: object = {}) => seed('.synapse/rem', 'Inbox-Stub-rem-p1.json', {
		candidates: [{
			targetPath: 'Inbox/Alpha.md', targetDisplayName: 'Alpha', matchedText: 'Alpha', matchType: 'title', confidence: 1,
			occurrences: [{ lineNumber: 0, lineText: 'Alpha topic here.', startOffset: 0, endOffset: 5 }],
		}], ...overrides,
	});
	const seedEnrichment = () => seed('.synapse/enrichments', 'Inbox-Stub-enrich-p1.json', {
		triggerSource: 'manual', result: { tags: [{ tag: 'alpha' }], internalLinks: [], externalLinks: [], frontmatter: [] },
	});

	it('accepts an elaboration', async () => {
		seedElaboration();
		rename(OLD, NEW);
		expect(await modules.elaboration.acceptProposal('p1')).toEqual({ status: 'applied', written: [NEW] });
		expect(contentOf(NEW)).toBe('Rewritten body.\n');
	});

	it('accepts an enrichment', async () => {
		seedEnrichment();
		rename(OLD, NEW);
		expect(await modules.enrichment.acceptProposal('p1')).toEqual({ status: 'applied', written: [NEW] });
		expect(contentOf(NEW)).toContain('alpha');
	});

	it('accepts an illustration', async () => {
		seed('.synapse/illustrate', 'Inbox-Stub-illustrate-p1.json', {
			items: [{ id: 'i1', kind: 'diagram', caption: 'Flow', anchor: 'Alpha topic here.', mermaid: 'graph TD; A-->B' }],
		});
		rename(OLD, NEW);
		expect(await modules.illustrate.acceptProposal('p1', ['i1'])).toEqual({ status: 'applied', written: [NEW] });
		expect(contentOf(NEW)).toContain('graph TD; A-->B');
	});

	it('accepts a title, renaming the note inside its new folder', async () => {
		seedTitle();
		rename(OLD, NEW);
		expect(await modules.title.acceptProposal('p1')).toEqual({ status: 'applied', written: ['Done/Alpha.md'] });
		expect([...notes.keys()]).toEqual(['Done/Alpha.md']);
		expect(await modules.title.getPendingProposals()).toEqual([]);
	});

	it('accepts REM links, also when the linked note moved', async () => {
		addNote('Inbox/Alpha.md', '');
		seedRem();
		rename(OLD, NEW);
		rename('Inbox/Alpha.md', 'Topics/Alpha.md');
		expect(await modules.rem.acceptProposal('p1', ['Alpha'])).toEqual({ status: 'applied', written: [NEW] });
		expect(contentOf(NEW)).toBe('[[Alpha]] topic here.\n');
	});

	it('links to a REM target under its new name', async () => {
		addNote('Inbox/Alpha.md', '');
		seedRem();
		rename('Inbox/Alpha.md', 'Inbox/Alpha particles.md');
		const [pending] = await modules.rem.getPendingProposals();
		expect(pending.candidates[0]).toMatchObject({ targetPath: 'Inbox/Alpha particles.md', targetDisplayName: 'Alpha particles' });
		await modules.rem.acceptProposal('p1', ['Alpha']);
		expect(contentOf(OLD)).toBe('[[Alpha particles|Alpha]] topic here.\n');
	});

	it('undoes accepted REM links after the note moved', async () => {
		addNote('Inbox/Alpha.md', '');
		seedRem();
		await modules.rem.acceptProposal('p1', ['Alpha']);
		rename(OLD, NEW);
		await modules.rem.undoProposal('p1');
		expect(contentOf(NEW)).toBe(BODY);
	});

	it('redoes the dedup keys, so a rescan does not repeat the proposal', async () => {
		seedElaboration();
		seedTitle();
		rename(OLD, NEW);
		expect((await modules.elaboration.getPendingProposals())[0].contentKey).toBe(proposalContentKey(NEW, BODY, REASONS, settings));
		expect((await modules.title.getPendingProposals())[0].contentKey).toBe(titleContentKey(NEW, BODY, 'Stub', 'content-mismatch', settings));
	});

	it('keeps an outdated dedup key, so a changed note can be proposed again', async () => {
		seedTitle();
		notes.get(OLD)!.content = 'Edited since.\n';
		const [before] = await modules.title.getPendingProposals();
		rename(OLD, NEW);
		expect((await modules.title.getPendingProposals())[0].contentKey).toBe(before.contentKey);
	});

	it('redoes the title collision hint for the new folder', async () => {
		addNote('Done/Alpha.md', '');
		seedTitle();
		rename(OLD, NEW);
		expect((await modules.title.getPendingProposals())[0].conflictsWith).toBe('Done/Alpha.md');
		rename(NEW, 'Later/Stub.md');
		expect((await modules.title.getPendingProposals())[0].conflictsWith).toBeUndefined();
	});

	it('redoes the title dedup key when the note was renamed and moved at once', async () => {
		seedTitle();
		rename(OLD, 'Inbox/Draft.md');
		rename('Inbox/Draft.md', 'Done/Draft.md');
		const [proposal] = await modules.title.getPendingProposals();
		expect(proposal.sourceNotePath).toBe('Done/Draft.md');
		expect(proposal.contentKey).toBe(titleContentKey('Done/Draft.md', BODY, 'Draft', 'content-mismatch', settings));
	});

	it.each([
		['content-mismatch' as const, OLD, NEW, 'Stub'],
		['untitled' as const, 'Inbox/Untitled.md', 'Done/Untitled.md', 'Untitled'],
	])('keys a new title proposal (%s) to where the note is once the AI answers', async (trigger, from, to, title) => {
		addNote(from, BODY);
		const { file } = notes.get(from)!;
		const answer = async () => {
			rename(from, to);
			file.path = to;
			return { isMismatch: true, suggestedTitle: 'Alpha', title: 'Alpha', reasoning: 'r' };
		};
		Object.assign(modules.title['suggester'], { suggestTitle: answer, checkTitleMismatch: answer });
		await modules.title.checkTitle(from);
		const [proposal] = await modules.title.getPendingProposals();
		expect(proposal).toMatchObject({ sourceNotePath: to, contentKey: titleContentKey(to, BODY, title, trigger, settings) });
	});

	it('renames once when a colliding title is accepted twice', async () => {
		addNote('Inbox/Alpha.md', '');
		seedTitle();
		const accept = () => modules.title.acceptProposal('p1', { resolution: 'iterate' });
		let second: ReturnType<typeof accept> | undefined;
		const remediate = vi.fn(async () => { second ??= accept(); await new Promise((resolve) => setTimeout(resolve, 5)); });
		Object.assign(modules.title, { remediateBacklinks: remediate });
		expect(await accept()).toEqual({ status: 'applied', written: ['Inbox/Alpha-1.md'] });
		expect((await second)?.status).toBe('skipped');
		expect([...notes.keys()].sort()).toEqual(['Inbox/Alpha-1.md', 'Inbox/Alpha.md']);
	});

	it('moves other REM proposals past a malformed one', async () => {
		records.set('.synapse/rem/broken.json', JSON.stringify({ id: 'p0', sourceNotePath: OLD, status: 'pending' }));
		seedRem();
		rename(OLD, NEW);
		expect((await modules.rem.getPendingProposals()).map((p) => p.sourceNotePath)).toEqual([NEW]);
	});

	it('follows a rename by hand, and settles a title the note now has', async () => {
		seedTitle();
		rename(OLD, 'Inbox/Draft.md');
		expect((await modules.title.getPendingProposals())[0].currentTitle).toBe('Draft');
		rename('Inbox/Draft.md', 'Inbox/Alpha.md');
		expect(await modules.title.getPendingProposals()).toEqual([]);
	});
});
