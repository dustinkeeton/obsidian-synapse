import { App, normalizePath, TFile } from 'obsidian';
import type { SynapseSettings } from '../settings';
import { isNoteProposal, NoteProposalStore, proposalFileStem } from '../shared';
import { titleContentKey } from './content-key';
import type { TitleProposal, TitleProposalStatus } from './types';

function isTitleProposal(v: unknown): v is TitleProposal {
	return isNoteProposal(v);
}

export class TitleProposalStore extends NoteProposalStore<TitleProposal> {
	/** Proposal id -> path its running accept renames the note to. */
	private readonly accepting = new Map<string, string>();

	constructor(app: App, private getSettings: () => SynapseSettings) {
		super(app, isTitleProposal);
	}

	protected get folderPath(): string {
		return this.getSettings().title.proposalFolderPath;
	}

	async updateStatus(id: string, status: TitleProposalStatus): Promise<void> {
		await this.patch(id, { status });
	}

	async setConflict(id: string, conflictsWith: string): Promise<void> {
		await this.patch(id, { conflictsWith });
	}

	/** Runs an accept's rename; the rename event then settles the proposal instead of moving it along as pending. */
	async whileAccepting<R>(id: string, newPath: string, accept: () => Promise<R>): Promise<R> {
		this.accepting.set(id, newPath);
		try {
			return await accept();
		} finally {
			this.accepting.delete(id);
		}
	}

	/** A note that now has the proposed title settles the proposal; otherwise the collision hint is redone for the new folder. */
	protected async relocate(proposal: TitleProposal, newPath: string): Promise<TitleProposal> {
		const slash = newPath.lastIndexOf('/');
		const currentTitle = newPath.slice(slash + 1).replace(/\.md$/, '');
		if (currentTitle === proposal.proposedTitle || this.accepting.get(proposal.id) === newPath) return { ...proposal, status: 'accepted' };
		const target = normalizePath(`${newPath.slice(0, slash + 1)}${proposal.proposedTitle}.md`);
		return {
			...proposal,
			sourceNotePath: newPath,
			currentTitle,
			contentKey: await this.movedContentKey(proposal, newPath, currentTitle),
			conflictsWith: this.app.vault.getAbstractFileByPath(target) ? target : undefined,
		};
	}

	/** The key covers the note path, so it is redone while the note is unchanged; else a rejected title would come back (#408). */
	private async movedContentKey(proposal: TitleProposal, newPath: string, title: string): Promise<string | undefined> {
		const file = this.app.vault.getAbstractFileByPath(newPath);
		if (!proposal.contentKey || !(file instanceof TFile)) return proposal.contentKey;
		const content = await this.app.vault.cachedRead(file);
		const key = (path: string, name: string) => titleContentKey(path, content, name, proposal.trigger, this.getSettings());
		return key(proposal.sourceNotePath, proposal.currentTitle) === proposal.contentKey ? key(newPath, title) : proposal.contentKey;
	}

	protected fileName(proposal: TitleProposal): string {
		const shortId = proposal.id.slice(0, 8).replace(/[^a-zA-Z0-9-]/g, '');
		return `${proposalFileStem(proposal.sourceNotePath)}-title-${shortId}.json`;
	}
}
