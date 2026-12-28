import { describe, it, expect, vi, afterEach } from 'vitest';
import type { App } from 'obsidian';
import { runUnlessGone } from './vanished-note';

const appWith = (...paths: string[]) =>
	({ vault: { adapter: { exists: async (path: string) => paths.includes(path) } } }) as unknown as App;

describe('runUnlessGone', () => {
	afterEach(() => vi.restoreAllMocks());

	it('passes a result through', async () => {
		expect(await runUnlessGone(appWith(), { path: 'a.md' }, async () => 7)).toBe(7);
	});

	it('resolves null when the note is gone', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await runUnlessGone(appWith(), { path: 'a.md' }, async () => { throw new Error('ENOENT'); })).toBeNull();
	});

	it('rethrows while the note is there, following a rename made during the step', async () => {
		const note = { path: 'a.md' };
		await expect(runUnlessGone(appWith('b.md'), note, async () => {
			note.path = 'b.md';
			throw new Error('API error');
		})).rejects.toThrow('API error');
	});
});
