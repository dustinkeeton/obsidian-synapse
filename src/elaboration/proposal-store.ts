import type { App } from 'obsidian';
import type { SynapseSettings } from '../settings';
import { generateId, isNoteProposal, NoteProposalStore, proposalFileStem } from '../shared';
import { proposalContentKey } from './proposer';
import type { Proposal } from './types';

function isProposal(v: unknown): v is Proposal {
	return isNoteProposal(v);
}

export class ProposalStore extends NoteProposalStore<Proposal> {
	constructor(app: App, private getSettings: () => SynapseSettings) {
		super(app, isProposal);
	}

	protected get folderPath(): string {
		return this.getSettings().elaboration.proposalFolderPath;
	}

	async updateStatus(id: string, status: Proposal['status']): Promise<void> {
		await this.patch(id, { status });
	}

	/** Saves a generated proposal. Ids hash the note path, so one that moved away may still hold this id. */
	saveNew(proposal: Proposal): Promise<Proposal> {
		return this.exclusive(async () => {
			const holder = await this.find(proposal.id);
			const sameNote = holder?.proposal.sourceNotePath === proposal.sourceNotePath;
			const saved = holder && !sameNote ? { ...proposal, id: generateId() } : proposal;
			await this.write(holder && sameNote ? holder.file : this.filePath(saved), saved);
			return saved;
		});
	}

	/** The dedup key covers the note path, so it is redone; else a rescan would propose the same rewrite again. */
	protected relocate(proposal: Proposal, newPath: string): Proposal {
		if (!proposal.contentKey) return { ...proposal, sourceNotePath: newPath };
		const key = (path: string) => proposalContentKey(path, proposal.originalContent, proposal.detectionReasons, this.getSettings());
		const current = proposal.contentKey === key(proposal.sourceNotePath);
		return { ...proposal, sourceNotePath: newPath, contentKey: current ? key(newPath) : proposal.contentKey };
	}

	protected fileName(proposal: Proposal): string {
		const shortId = proposal.id.slice(0, 8).replace(/[^a-zA-Z0-9-]/g, '');
		return `${proposalFileStem(proposal.sourceNotePath)}-${shortId}.json`;
	}
}
