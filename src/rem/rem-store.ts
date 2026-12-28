import type { App } from 'obsidian';
import type { SynapseSettings } from '../settings';
import { isNoteProposal, isRecord, NoteProposalStore, proposalFileStem } from '../shared';
import type { MovePath } from '../shared';
import type { RemProposal, RemProposalStatus } from './types';

function isRemProposal(v: unknown): v is RemProposal {
	return isNoteProposal(v) && 'candidates' in v && Array.isArray(v.candidates)
		&& v.candidates.every((c) => isRecord(c) && typeof c.targetPath === 'string');
}

/** Persists REM proposals as JSON files. */
export class RemStore extends NoteProposalStore<RemProposal> {
	constructor(app: App, private getSettings: () => SynapseSettings) {
		super(app, isRemProposal);
	}

	protected get folderPath(): string {
		return this.getSettings().rem.remFolderPath;
	}

	async updateStatus(
		id: string,
		status: RemProposalStatus,
		acceptedLinks?: string[],
		originalContent?: string
	): Promise<void> {
		await this.patch(id, {
			status,
			...(acceptedLinks ? { acceptedLinks } : {}),
			...(originalContent !== undefined ? { originalContent } : {}),
		});
	}

	/** Undo restores an accepted proposal's note by path. */
	protected isLive(proposal: RemProposal): boolean {
		return proposal.status !== 'rejected';
	}

	/** Any proposal may link to the renamed note, which its file name does not show. */
	protected mayMention(): boolean {
		return true;
	}

	/** Link targets follow too: an accept would otherwise write a link to the old path. */
	protected async follow(proposal: RemProposal, move: MovePath): Promise<RemProposal> {
		const next = await super.follow(proposal, move);
		if (!this.isLive(next) || !next.candidates.some((c) => move(c.targetPath) !== null)) return next;
		return {
			...next,
			candidates: next.candidates.map((c) => {
				const targetPath = move(c.targetPath);
				if (targetPath === null) return c;
				return { ...c, targetPath, targetDisplayName: targetPath.slice(targetPath.lastIndexOf('/') + 1).replace(/\.md$/i, '') };
			}),
		};
	}

	protected fileName(proposal: RemProposal): string {
		const shortId = proposal.id.slice(0, 8).replace(/[^a-zA-Z0-9]/g, '');
		return `${proposalFileStem(proposal.sourceNotePath)}-rem-${shortId}.json`;
	}
}
