import type { App } from 'obsidian';
import type { SynapseSettings } from '../settings';
import { isNoteProposal, NoteProposalStore, proposalFileStem } from '../shared';
import type { EnrichmentProposal, EnrichmentStatus } from './types';

function isEnrichmentProposal(v: unknown): v is EnrichmentProposal {
	return isNoteProposal(v);
}

/** Persists enrichment proposals as JSON files in .synapse/enrichments/. */
export class EnrichmentStore extends NoteProposalStore<EnrichmentProposal> {
	constructor(app: App, private getSettings: () => SynapseSettings) {
		super(app, isEnrichmentProposal);
	}

	protected get folderPath(): string {
		return this.getSettings().enrichment.enrichmentFolderPath;
	}

	async updateStatus(
		id: string,
		status: EnrichmentStatus,
		acceptedItems?: EnrichmentProposal['acceptedItems']
	): Promise<void> {
		await this.patch(id, { status, ...(acceptedItems ? { acceptedItems } : {}) });
	}

	async updateResult(id: string, result: EnrichmentProposal['result']): Promise<void> {
		await this.patch(id, { result });
	}

	/** Undo finds an accepted proposal by its note's path. */
	protected isLive(proposal: EnrichmentProposal): boolean {
		return proposal.status !== 'rejected';
	}

	protected fileName(proposal: EnrichmentProposal): string {
		const shortId = proposal.id.slice(0, 8).replace(/[^a-zA-Z0-9]/g, '');
		return `${proposalFileStem(proposal.sourceNotePath)}-enrich-${shortId}.json`;
	}
}
