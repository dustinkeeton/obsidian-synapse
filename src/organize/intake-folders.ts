import { normalizePath } from 'obsidian';
import type { SynapseSettings } from '../settings';

/**
 * True for folders intake owns, which are never a note's home: the intake folder with everything under it
 * (capture log included) and the "Move when done" folder itself, whose subfolders stay eligible.
 */
export function isIntakeOwnedFolder(dir: string, intake: SynapseSettings['intake']): boolean {
	if (!intake.enabled) return false;
	const intakeFolder = intake.intakeFolder.trim();
	if (intakeFolder) {
		const root = normalizePath(intakeFolder);
		if (dir === root || dir.startsWith(`${root}/`)) return true;
	}
	const fallback = intake.moveWhenDone?.trim();
	return !!fallback && dir === normalizePath(fallback);
}
