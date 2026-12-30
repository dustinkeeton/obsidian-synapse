import type { App } from 'obsidian';
import { redactError } from './redact';

/** True when nothing is on disk at the note's current path. */
export async function noteIsGone(app: App, note: { path: string }): Promise<boolean> {
	return !(await app.vault.adapter.exists(note.path));
}

/**
 * Run one note's step of a batch. Resolves null when it failed because the note
 * was deleted or moved away mid-run (e.g. by sync), so the batch can go on.
 */
export async function runUnlessGone<T>(app: App, note: { path: string }, step: () => Promise<T>): Promise<T | null> {
	try {
		return await step();
	} catch (error) {
		if (!(await noteIsGone(app, note))) throw error;
		console.warn('[Synapse] Skipped a note that disappeared mid-run:', redactError(error));
		return null;
	}
}
