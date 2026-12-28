import { App, normalizePath } from 'obsidian';
import { ensureFolder } from './file-utils';
import { isRecord, readJsonFile } from './json-utils';
import { redactError } from './redact';

/** Fields every stored proposal about a single note carries. */
export interface NoteProposal {
	id: string;
	sourceNotePath: string;
	status: string;
}

/** New path of `path` after a rename of it or of a folder above it; null when the rename does not touch it. */
export type MovePath = (path: string) => string | null;

/** Structural guard for the fields the store keys off; feature payloads are not re-validated. */
export function isNoteProposal(v: unknown): v is NoteProposal {
	return isRecord(v) && typeof v.id === 'string' && typeof v.sourceNotePath === 'string' && typeof v.status === 'string';
}

/** Leading part of a proposal's file name, derived from its source path. */
export function proposalFileStem(path: string): string {
	return path
		.replace(/\.md$/, '')
		.replace(/\//g, '-')
		.replace(/[\0]/g, '')
		.replace(/\.\./g, '_');
}

/**
 * JSON-file persistence for proposals about one note, one file per proposal. Pending proposals follow their note
 * through vault renames (#654). Every operation runs one at a time, in call order.
 */
export abstract class NoteProposalStore<T extends NoteProposal> {
	private tail: Promise<void> = Promise.resolve();
	/** Renames the queued pass will apply; null once anything is queued behind it, so a later rename never overtakes a save. */
	private batch: { renames: Array<{ from: string; move: MovePath }>; done: Promise<boolean> } | null = null;

	constructor(
		protected readonly app: App,
		private readonly guard: (v: unknown) => v is T
	) {}

	protected abstract get folderPath(): string;

	/** Must start with `proposalFileStem(sourceNotePath)` and a dash; {@link followRename} selects files by it. */
	protected abstract fileName(proposal: T): string;

	async init(): Promise<void> {
		await ensureFolder(this.app, this.folderPath);
	}

	/** Stores a new proposal. Change a stored one through {@link patch}: a loaded copy may hold the path from before a rename. */
	save(proposal: T): Promise<void> {
		return this.exclusive(() => this.write(this.filePath(proposal), proposal));
	}

	load(id: string): Promise<T | null> {
		return this.exclusive(async () => (await this.find(id))?.proposal ?? null);
	}

	/** Every readable proposal; missing and invalid files are skipped. */
	loadAll(): Promise<T[]> {
		return this.exclusive(async () => {
			const proposals: T[] = [];
			for (const file of await this.listFiles()) {
				const proposal = await this.read(file);
				if (proposal) proposals.push(proposal);
			}
			return proposals;
		});
	}

	async loadPending(): Promise<T[]> {
		return (await this.loadAll()).filter((p) => p.status === 'pending');
	}

	async loadForNote(notePath: string): Promise<T[]> {
		return (await this.loadAll()).filter((p) => p.sourceNotePath === notePath);
	}

	async delete(id: string): Promise<void> {
		await this.exclusive(async () => {
			const found = await this.find(id);
			if (found) await this.app.vault.adapter.remove(found.file);
		});
	}

	/** Points proposals at a renamed or moved note or folder. Returns whether any changed. */
	followRename(oldPath: string, newPath: string): Promise<boolean> {
		const from = normalizePath(oldPath);
		const to = normalizePath(newPath);
		const rename = {
			from,
			move: (path: string) => (path === from || path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : null),
		};
		// A folder rename also reports each note inside it, so renames reported together share one pass.
		if (this.batch) {
			this.batch.renames.push(rename);
			return this.batch.done.then(() => false, () => false);
		}
		const renames = [rename];
		const done = this.exclusive(() => {
			if (this.batch?.renames === renames) this.batch = null;
			return this.applyRenames(renames);
		});
		this.batch = { renames, done };
		return done;
	}

	private async applyRenames(renames: Array<{ from: string; move: MovePath }>): Promise<boolean> {
		// Only the final path is looked up in the vault: a note renamed twice is already gone from the one between.
		const move: MovePath = (path) => {
			const moved = renames.reduce((current, rename) => rename.move(current) ?? current, path);
			return moved === path ? null : moved;
		};
		let changed = false;
		for (const file of await this.listFiles()) {
			if (!renames.some(({ from }) => this.mayMention(file.slice(file.lastIndexOf('/') + 1), from))) continue;
			try {
				const stored = await this.read(file);
				if (!stored) continue;
				const proposal = await this.follow(stored, move);
				if (proposal === stored) continue;
				await this.replaceFile(file, proposal);
				changed = true;
			} catch (error) {
				console.warn('[Synapse] A stored proposal could not follow its renamed note:', redactError(error));
			}
		}
		return changed;
	}

	/** Merges `changes` into the stored proposal. */
	protected async patch(id: string, changes: Partial<T>): Promise<void> {
		await this.exclusive(async () => {
			const found = await this.find(id);
			if (found) await this.write(found.file, { ...found.proposal, ...changes });
		});
	}

	/** Whether a file can hold a proposal that mentions `path`, judged by name so unrelated files are never read. */
	protected mayMention(fileName: string, path: string): boolean {
		return fileName.toLowerCase().startsWith(`${proposalFileStem(path)}-`.toLowerCase());
	}

	/** Whether a proposal in this state still acts on its note. */
	protected isLive(proposal: T): boolean {
		return proposal.status === 'pending';
	}

	/** Applies one rename; returns the same object when it does not concern the proposal. */
	protected async follow(proposal: T, move: MovePath): Promise<T> {
		const moved = this.isLive(proposal) ? move(proposal.sourceNotePath) : null;
		return moved === null ? proposal : this.relocate(proposal, moved);
	}

	/** The proposal once its note sits at `newPath`. Must not call the public methods: they wait for this rename. */
	protected relocate(proposal: T, newPath: string): T | Promise<T> {
		return { ...proposal, sourceNotePath: newPath };
	}

	protected read(file: string): Promise<T | null> {
		return readJsonFile(this.app.vault.adapter, file, this.guard);
	}

	protected async find(id: string): Promise<{ file: string; proposal: T } | null> {
		for (const file of await this.listFiles()) {
			const proposal = await this.read(file);
			if (proposal?.id === id) return { file, proposal };
		}
		return null;
	}

	protected filePath(proposal: T): string {
		return normalizePath(`${this.folderPath}/${this.fileName(proposal)}`);
	}

	/** Saves `proposal` under its new file name and removes the old file. */
	private async replaceFile(oldFile: string, proposal: T): Promise<void> {
		const newFile = this.filePath(proposal);
		// On a case-insensitive disk names differing only in case are one file: rewrite it in place, never remove it.
		const sameFile = oldFile.toLowerCase() === newFile.toLowerCase();
		await this.write(sameFile ? oldFile : newFile, proposal);
		if (!sameFile) await this.app.vault.adapter.remove(oldFile);
	}

	protected async write(file: string, proposal: T): Promise<void> {
		await ensureFolder(this.app, this.folderPath);
		await this.app.vault.adapter.write(file, JSON.stringify(proposal, null, 2));
	}

	private async listFiles(): Promise<string[]> {
		const folder = normalizePath(this.folderPath);
		if (!(await this.app.vault.adapter.exists(folder))) return [];
		return (await this.app.vault.adapter.list(folder)).files.filter((f) => f.endsWith('.json'));
	}

	/** Queues `task` behind everything called before it. Calling a public method inside it would deadlock. */
	protected exclusive<R>(task: () => Promise<R>): Promise<R> {
		this.batch = null;
		const run = this.tail.then(task);
		this.tail = run.then(() => undefined, () => undefined);
		return run;
	}
}
