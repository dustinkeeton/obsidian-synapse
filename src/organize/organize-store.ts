import { App, normalizePath } from 'obsidian';
import { SynapseSettings } from '../settings';
import { ensureFolder, isNoteProposal, isRecord, NoteProposalStore, proposalFileStem, readJsonFile } from '../shared';
import { OrganizeProposal, OrganizeProposalStatus, OrganizeSnapshot } from './types';

/** On-disk shape: `proposalKind` is absent on files written before relocations became proposals. */
type StoredProposal = Omit<OrganizeProposal, 'proposalKind'> & Partial<Pick<OrganizeProposal, 'proposalKind'>>;

function isStoredProposal(v: unknown): v is StoredProposal {
	return isNoteProposal(v);
}

/** Every proposal written before `proposalKind` existed proposed a new folder. */
function withProposalKind(stored: StoredProposal): OrganizeProposal {
	return { ...stored, proposalKind: stored.proposalKind ?? 'new-directory' };
}

/**
 * Structural guard for a persisted {@link OrganizeSnapshot}. Requires the
 * path-pair fields used for undo; replaces the previous unchecked
 * `as OrganizeSnapshot` cast.
 */
function isOrganizeSnapshot(v: unknown): v is OrganizeSnapshot {
	return (
		isRecord(v) &&
		typeof v.id === 'string' &&
		typeof v.currentPath === 'string' &&
		typeof v.originalPath === 'string'
	);
}

class OrganizeProposalFiles extends NoteProposalStore<OrganizeProposal> {
	constructor(app: App, private getSettings: () => SynapseSettings) {
		super(app, (v): v is OrganizeProposal => isStoredProposal(v));
	}

	protected get folderPath(): string {
		return this.getSettings().organize.proposalFolderPath;
	}

	async updateStatus(id: string, status: OrganizeProposalStatus): Promise<void> {
		await this.patch(id, { status });
	}

	/** A note that now sits in the proposed folder settles the proposal. */
	protected relocate(proposal: OrganizeProposal, newPath: string): OrganizeProposal {
		const folder = newPath.slice(0, Math.max(0, newPath.lastIndexOf('/')));
		return folder === proposal.proposedDirectory
			? { ...proposal, status: 'accepted' }
			: { ...proposal, sourceNotePath: newPath };
	}

	protected async read(file: string): Promise<OrganizeProposal | null> {
		const stored = await readJsonFile(this.app.vault.adapter, file, isStoredProposal);
		return stored ? withProposalKind(stored) : null;
	}

	protected fileName(proposal: OrganizeProposal): string {
		const shortId = proposal.id.slice(0, 8).replace(/[^a-zA-Z0-9]/g, '');
		return `${proposalFileStem(proposal.sourceNotePath)}-organize-${shortId}.json`;
	}
}

/**
 * Persists organize proposals and undo snapshots as JSON files.
 * Proposals live in .synapse/organize/proposals/.
 * Snapshots live in .synapse/organize/snapshots/.
 */
export class OrganizeStore {
	private readonly proposals: OrganizeProposalFiles;

	constructor(
		private app: App,
		private getSettings: () => SynapseSettings
	) {
		this.proposals = new OrganizeProposalFiles(app, getSettings);
	}

	private get snapshotFolder(): string {
		return this.getSettings().organize.snapshotFolderPath;
	}

	async init(): Promise<void> {
		await this.proposals.init();
		await ensureFolder(this.app, this.snapshotFolder);
	}

	// ── Proposals ──

	saveProposal(proposal: OrganizeProposal): Promise<void> {
		return this.proposals.save(proposal);
	}

	loadProposal(id: string): Promise<OrganizeProposal | null> {
		return this.proposals.load(id);
	}

	loadAllProposals(): Promise<OrganizeProposal[]> {
		return this.proposals.loadAll();
	}

	loadPendingProposals(): Promise<OrganizeProposal[]> {
		return this.proposals.loadPending();
	}

	updateProposalStatus(id: string, status: OrganizeProposalStatus): Promise<void> {
		return this.proposals.updateStatus(id, status);
	}

	followRename(oldPath: string, newPath: string): Promise<boolean> {
		return this.proposals.followRename(oldPath, newPath);
	}

	deleteProposal(id: string): Promise<void> {
		return this.proposals.delete(id);
	}

	// ── Snapshots (undo) ──

	async saveSnapshot(snapshot: OrganizeSnapshot): Promise<void> {
		await ensureFolder(this.app, this.snapshotFolder);
		const path = this.snapshotPath(snapshot.currentPath);
		const data = JSON.stringify(snapshot, null, 2);
		await this.app.vault.adapter.write(path, data);
	}

	async loadSnapshot(currentPath: string): Promise<OrganizeSnapshot | null> {
		const path = this.snapshotPath(currentPath);
		return readJsonFile(this.app.vault.adapter, path, isOrganizeSnapshot);
	}

	async loadAllSnapshots(): Promise<OrganizeSnapshot[]> {
		const files = await this.listFiles(this.snapshotFolder);
		const snapshots: OrganizeSnapshot[] = [];
		for (const filePath of files) {
			const snapshot = await readJsonFile(this.app.vault.adapter, filePath, isOrganizeSnapshot);
			if (snapshot) snapshots.push(snapshot);
		}
		return snapshots;
	}

	async removeSnapshot(currentPath: string): Promise<void> {
		const path = this.snapshotPath(currentPath);
		try {
			const exists = await this.app.vault.adapter.exists(path);
			if (exists) {
				await this.app.vault.adapter.remove(path);
			}
		} catch {
			// Ignore
		}
	}

	// ── Helpers ──

	private snapshotPath(currentPath: string): string {
		const safe = currentPath.replace(/[/\\]/g, '__').replace(/\.md$/, '');
		return normalizePath(`${this.snapshotFolder}/${safe}.json`);
	}

	private async listFiles(folder: string): Promise<string[]> {
		const normalized = normalizePath(folder);
		const exists = await this.app.vault.adapter.exists(normalized);
		if (!exists) return [];
		const files = await this.app.vault.adapter.list(normalized);
		return files.files.filter(f => f.endsWith('.json'));
	}
}
