import type { App } from 'obsidian';
import type { SynapseSettings } from '../settings';
import { isNoteProposal, NoteProposalStore, proposalFileStem } from '../shared';
import type { IllustrateProposal, IllustrateProposalStatus } from './types';

function isIllustrateProposal(v: unknown): v is IllustrateProposal {
	return isNoteProposal(v) && 'items' in v && Array.isArray(v.items);
}

/** Persists illustrate proposals as JSON files. */
export class IllustrateStore extends NoteProposalStore<IllustrateProposal> {
	constructor(app: App, private getSettings: () => SynapseSettings) {
		super(app, isIllustrateProposal);
	}

	protected get folderPath(): string {
		return this.getSettings().illustrate.proposalFolderPath;
	}

	async updateStatus(id: string, status: IllustrateProposalStatus, acceptedItemIds?: string[]): Promise<void> {
		await this.patch(id, { status, ...(acceptedItemIds ? { acceptedItemIds } : {}) });
	}

	protected fileName(proposal: IllustrateProposal): string {
		const shortId = proposal.id.slice(0, 8).replace(/[^a-zA-Z0-9]/g, '');
		return `${proposalFileStem(proposal.sourceNotePath)}-illustrate-${shortId}.json`;
	}
}
