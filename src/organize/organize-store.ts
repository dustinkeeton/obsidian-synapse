import { App, normalizePath } from 'obsidian';
import { SynapseSettings } from '../settings';
import { ensureFolder, isRecord, readJsonFile } from '../shared';
import { OrganizeProposal, OrganizeProposalStatus, OrganizeSnapshot } from './types';

/** On-disk shape: `proposalKind` is absent on files written before relocations became proposals. */
type StoredProposal = Omit<OrganizeProposal, 'proposalKind'> & Partial<Pick<OrganizeProposal, 'proposalKind'>>;

/** Structural guard for a persisted {@link OrganizeProposal}. */
function isStoredProposal(v: unknown): v is StoredProposal {
	return (
		isRecord(v) &&
		typeof v.id === 'string' &&
		typeof v.sourceNotePath === 'string' &&
		typeof v.status === 'string'
	);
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

/** Leading part of a proposal's file name, derived from its source path. */
function sourceFileStem(path: string): string {
	return path
		.replace(/\.md$/, '')
		.replace(/\//g, '-')
		.replace(/[\0]/g, '')
		.replace(/\.\./g, '_');
}

/**
 * Persists organize proposals and undo snapshots as JSON files.
 * Proposals live in .synapse/organize/proposals/.
 * Snapshots live in .synapse/organize/snapshots/.
 */
export class OrganizeStore {
	constructor(
		private app: App,
		private getSettings: () => SynapseSettings
	) {}

	private get proposalFolder(): string {
		return this.getSettings().organize.proposalFolderPath;
	}

	private get snapshotFolder(): string {
		return this.getSettings().organize.snapshotFolderPath;
	}

	async init(): Promise<void> {
		await ensureFolder(this.app, this.proposalFolder);
		await ensureFolder(this.app, this.snapshotFolder);
	}

	// ── Proposals ──

	async saveProposal(proposal: OrganizeProposal): Promise<void> {
		await ensureFolder(this.app, this.proposalFolder);
		const fileName = this.proposalFileName(proposal);
		const path = normalizePath(`${this.proposalFolder}/${fileName}`);
		const content = JSON.stringify(proposal, null, 2);
		await this.app.vault.adapter.write(path, content);
	}

	async loadProposal(id: string): Promise<OrganizeProposal | null> {
		const files = await this.listFiles(this.proposalFolder);
		for (const filePath of files) {
			const proposal = await this.readProposal(filePath);
			if (proposal && proposal.id === id) return proposal;
		}
		return null;
	}

	async loadAllProposals(): Promise<OrganizeProposal[]> {
		const files = await this.listFiles(this.proposalFolder);
		const proposals: OrganizeProposal[] = [];
		for (const filePath of files) {
			const proposal = await this.readProposal(filePath);
			// Skip missing/invalid files
			if (proposal) proposals.push(proposal);
		}
		return proposals;
	}

	async loadPendingProposals(): Promise<OrganizeProposal[]> {
		const all = await this.loadAllProposals();
		return all.filter(p => p.status === 'pending');
	}

	async updateProposalStatus(id: string, status: OrganizeProposalStatus): Promise<void> {
		const proposal = await this.loadProposal(id);
		if (!proposal) return;
		proposal.status = status;
		await this.saveProposal(proposal);
	}

	/**
	 * Points pending proposals at a renamed note, or at notes inside a renamed folder. One whose note now sits in
	 * its proposed folder is marked accepted. Proposals in `skip` are left alone. Returns whether any changed.
	 */
	async followRename(oldPath: string, newPath: string, skip: ReadonlySet<string>): Promise<boolean> {
		// File names start with the source path, so unrelated proposals are never read.
		const prefix = `${sourceFileStem(oldPath)}-`;
		let changed = false;
		for (const filePath of await this.listFiles(this.proposalFolder)) {
			if (!(filePath.split('/').pop() ?? '').startsWith(prefix)) continue;
			const proposal = await this.readProposal(filePath);
			if (!proposal || proposal.status !== 'pending' || skip.has(proposal.id)) continue;
			const source = proposal.sourceNotePath;
			if (source !== oldPath && !source.startsWith(`${oldPath}/`)) continue;

			const moved = `${newPath}${source.slice(oldPath.length)}`;
			if (moved.slice(0, Math.max(0, moved.lastIndexOf('/'))) === proposal.proposedDirectory) {
				await this.saveProposal({ ...proposal, status: 'accepted' });
			} else {
				await this.replaceProposalFile(filePath, { ...proposal, sourceNotePath: moved });
			}
			changed = true;
		}
		return changed;
	}

	async deleteProposal(id: string): Promise<void> {
		const files = await this.listFiles(this.proposalFolder);
		for (const filePath of files) {
			const proposal = await this.readProposal(filePath);
			if (proposal && proposal.id === id) {
				await this.app.vault.adapter.remove(filePath);
				return;
			}
		}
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

	/** Saves `proposal` under its new file name and removes the old file. */
	private async replaceProposalFile(oldFile: string, proposal: OrganizeProposal): Promise<void> {
		const newFile = normalizePath(`${this.proposalFolder}/${this.proposalFileName(proposal)}`);
		// On a case-insensitive disk both names are one file, so removing it last would delete the new copy.
		const caseOnly = oldFile !== newFile && oldFile.toLowerCase() === newFile.toLowerCase();
		if (caseOnly) await this.app.vault.adapter.remove(oldFile);
		await this.saveProposal(proposal);
		if (!caseOnly && oldFile !== newFile) await this.app.vault.adapter.remove(oldFile);
	}

	private async readProposal(filePath: string): Promise<OrganizeProposal | null> {
		const stored = await readJsonFile(this.app.vault.adapter, filePath, isStoredProposal);
		return stored ? withProposalKind(stored) : null;
	}

	private proposalFileName(proposal: OrganizeProposal): string {
		const shortId = proposal.id.slice(0, 8).replace(/[^a-zA-Z0-9]/g, '');
		return `${sourceFileStem(proposal.sourceNotePath)}-organize-${shortId}.json`;
	}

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
