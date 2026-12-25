import { App, normalizePath } from 'obsidian';
import { ensureFolder } from './file-utils';
import { isRecord, readJsonFile } from './json-utils';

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
 * through vault renames (#654). Status changes, deletes and renames run one at a time; reads wait for them.
 */
export abstract class NoteProposalStore<T extends NoteProposal> {
	private tail: Promise<void> = Promise.resolve();
	private readonly renames: Array<{ from: string; move: MovePath }> = [];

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

	async save(proposal: T): Promise<void> {
		await ensureFolder(this.app, this.folderPath);
		await this.app.vault.adapter.write(this.filePath(proposal), JSON.stringify(proposal, null, 2));
	}

	async load(id: string): Promise<T | null> {
		await this.tail;
		return (await this.find(id))?.proposal ?? null;
	}

	/** Every readable proposal; missing and invalid files are skipped. */
	async loadAll(): Promise<T[]> {
		await this.tail;
		const proposals: T[] = [];
		for (const file of await this.listFiles()) {
			const proposal = await this.read(file);
			if (proposal) proposals.push(proposal);
		}
		return proposals;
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
		this.renames.push({
			from,
			move: (path) => (path === from || path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : null),
		});
		return this.exclusive(async () => {
			// A folder rename also reports each note inside it, so one pass applies every rename waiting.
			const renames = this.renames.splice(0);
			let changed = false;
			for (const file of renames.length > 0 ? await this.listFiles() : []) {
				if (!renames.some(({ from: path }) => this.mayMention(file.slice(file.lastIndexOf('/') + 1), path))) continue;
				const stored = await this.read(file);
				if (!stored) continue;
				let proposal = stored;
				for (const { move } of renames) proposal = await this.follow(proposal, move);
				if (proposal === stored) continue;
				await this.replaceFile(file, proposal);
				changed = true;
			}
			return changed;
		});
	}

	/** Merges `changes` into the stored proposal. */
	protected async patch(id: string, changes: Partial<T>): Promise<void> {
		await this.exclusive(async () => {
			const found = await this.find(id);
			if (found) await this.save({ ...found.proposal, ...changes });
		});
	}

	/** Whether a file can hold a proposal that mentions `path`, judged by name so unrelated files are never read. */
	protected mayMention(fileName: string, path: string): boolean {
		return fileName.startsWith(`${proposalFileStem(path)}-`);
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

	/** The proposal once its note sits at `newPath`. Must not call the public loaders: they wait for this rename. */
	protected relocate(proposal: T, newPath: string): T | Promise<T> {
		return { ...proposal, sourceNotePath: newPath };
	}

	protected read(file: string): Promise<T | null> {
		return readJsonFile(this.app.vault.adapter, file, this.guard);
	}

	private async find(id: string): Promise<{ file: string; proposal: T } | null> {
		for (const file of await this.listFiles()) {
			const proposal = await this.read(file);
			if (proposal?.id === id) return { file, proposal };
		}
		return null;
	}

	private filePath(proposal: T): string {
		return normalizePath(`${this.folderPath}/${this.fileName(proposal)}`);
	}

	/** Saves `proposal` under its new file name and removes the old file. */
	private async replaceFile(oldFile: string, proposal: T): Promise<void> {
		const newFile = this.filePath(proposal);
		// On a case-insensitive disk both names are one file, so removing it last would delete the new copy.
		const caseOnly = oldFile !== newFile && oldFile.toLowerCase() === newFile.toLowerCase();
		if (caseOnly) await this.app.vault.adapter.remove(oldFile);
		await this.save(proposal);
		if (!caseOnly && oldFile !== newFile) await this.app.vault.adapter.remove(oldFile);
	}

	private async listFiles(): Promise<string[]> {
		const folder = normalizePath(this.folderPath);
		if (!(await this.app.vault.adapter.exists(folder))) return [];
		return (await this.app.vault.adapter.list(folder)).files.filter((f) => f.endsWith('.json'));
	}

	private exclusive<R>(task: () => Promise<R>): Promise<R> {
		const run = this.tail.then(task);
		this.tail = run.then(() => undefined, () => undefined);
		return run;
	}
}
