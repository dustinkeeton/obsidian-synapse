import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { App, Plugin, TFile as ObsidianTFile } from 'obsidian';
import { CLAIM_CONFIRM_MS, CLAIM_TTL_MS, IntakeClaims, claimHolder, deviceId, withClaim, withoutClaims } from './claim';
import { IntakeModule } from './index';
import { DEFAULT_SETTINGS } from '../settings';
import type { NotificationManager } from '../shared';
import { TFile } from '../__mocks__/obsidian';
import { makeModuleDeps } from '../__test-utils__/mock-factories';

const AT = Date.parse('2026-06-05T12:00:00.000Z');
const claim = { device: 'abc123', at: AT };

describe('claim text edits', () => {
	it.each([
		['no frontmatter', '# Note\n\nbody'],
		['an empty note', ''],
		['frontmatter', '---\ntags:\n  - a\n---\n# Note'],
		['CRLF frontmatter', '---\r\ntags: a\r\n---\r\n# Note'],
		['frontmatter that is not valid YAML', '---\na: [b\n: c\n---\nbody'],
		['a leading rule', '---\n---\nbody'],
	])('round-trips %s byte for byte', (_name, content) => {
		const claimed = withClaim(content, claim);
		expect(claimHolder(claimed, AT)).toEqual(claim);
		expect(withoutClaims(claimed)).toBe(content);
	});

	it('replaces an earlier claim instead of adding a second', () => {
		const next = { device: 'def456', at: AT + 1 };
		const twice = withClaim(withClaim('body', claim), next);
		expect(twice.match(/synapse-processing/g)).toHaveLength(1);
		expect(claimHolder(twice, AT)).toEqual(next);
	});

	it('names one holder when sync merged several claims, and drops only the asked one', () => {
		const line = (device: string, at: number) => `synapse-processing-${device}: ${new Date(at).toISOString()}\n`;
		const merged = (...lines: string[]) => `---\n${lines.join('')}---\nbody`;
		const early = line('zzz', AT), late = line('aaa', AT + 5), tie = line('bbb', AT);
		expect(claimHolder(merged(late, early), AT)?.device).toBe('zzz');
		expect(claimHolder(merged(early, tie), AT)?.device).toBe('bbb');
		expect(claimHolder(merged(early, late), AT + CLAIM_TTL_MS + 1)?.device).toBe('aaa');
		expect(withoutClaims(merged(early, late), 'zzz')).toBe(merged(late));
	});

	it('reads a quoted claim and ignores one in the body or with a bad time', () => {
		expect(claimHolder('---\nsynapse-processing-abc123: "2026-06-05T12:00:00.000Z"\n---\n', AT)).toEqual(claim);
		expect(claimHolder('synapse-processing-abc123: 2026-06-05T12:00:00.000Z', AT)).toBeNull();
		expect(claimHolder('---\nsynapse-processing-abc123: soon\n---\n', AT)).toBeNull();
	});
});

describe('deviceId', () => {
	it('is created once and kept in local storage', () => {
		const saved = new Map<string, string>();
		const app = {
			loadLocalStorage: (key: string) => saved.get(key) ?? null,
			saveLocalStorage: (key: string, value: string) => { saved.set(key, value); },
		} as unknown as App;
		const id = deviceId(app);
		expect(id).toMatch(/^[0-9a-z]+$/);
		expect(deviceId(app)).toBe(id);
	});

	it('still returns an id when the app has no local storage API', () => {
		expect(deviceId({} as App)).toMatch(/^[0-9a-z]+$/);
	});
});

describe('IntakeClaims', () => {
	beforeEach(() => { vi.stubGlobal('window', globalThis); });
	afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

	const file = new TFile('Inbox/voice.md') as unknown as ObsidianTFile;

	it('is refused, with no wait left behind, when disposed while the claim is being written', async () => {
		let finish!: () => void;
		const written = new Promise<void>((resolve) => { finish = resolve; });
		const setTimer = vi.spyOn(globalThis, 'setTimeout');
		const claims = new IntakeClaims({ vault: { process: async (_file: unknown, fn: (data: string) => string) => { fn('body'); await written; } } } as unknown as App, 15_000);
		const claimed = claims.claim(file);
		claims.dispose();
		finish();
		expect(await claimed).toBe(false);
		expect(setTimer).not.toHaveBeenCalled();
	});

	it('writes nothing and does not wait while another device holds the note', async () => {
		const held = withClaim('body', { device: 'other', at: Date.now() });
		const results: string[] = [];
		const claims = new IntakeClaims({ vault: { process: async (_file: unknown, fn: (data: string) => string) => { results.push(fn(held)); } } } as unknown as App, 15_000);
		expect(await claims.claim(file)).toBe(true);
		expect(results).toEqual([held]);
		expect(claims.heldHere(held)).toBe(false);
	});
});

const SYNC_MS = 2000;
const PIPELINE_MS = 20_000;
const NOTE = 'Inbox/voice.md';

/** How sync settles two devices' concurrent edits: the newer text wins, or both edits' lines are kept. */
type SyncMode = 'newest' | 'merge';

/** One device's copy of the vault. Every local write reaches the peers SYNC_MS later; a rename arrives as delete + create. */
class Device {
	readonly files = new Map<string, { file: ObsidianTFile; content: string; at: number }>();
	readonly peers: Device[] = [];
	readonly notifyError = vi.fn();
	readonly runs = vi.fn<(path: string) => void>();
	readonly intake: IntakeModule;
	readonly settings = structuredClone(DEFAULT_SETTINGS);
	pipeline: (file: ObsidianTFile) => Promise<void> = async () => {
		await new Promise((resolve) => setTimeout(resolve, PIPELINE_MS));
	};
	private readonly handlers: Record<string, (file: ObsidianTFile) => void> = {};

	constructor(confirmMs?: number, private readonly mode: SyncMode = 'newest') {
		const { settings } = this;
		settings.intake.moveWhenDone = 'Done';
		settings.intake.captureLog = false;
		const missing = (path: string) => new Error(`ENOENT: no such file or directory, open '${path}'`);
		const vault = {
			on: (event: string, cb: (file: ObsidianTFile) => void) => { this.handlers[event] = cb; return {}; },
			read: async (file: ObsidianTFile) => {
				const entry = this.files.get(file.path);
				if (!entry) throw missing(file.path);
				return entry.content;
			},
			process: async (file: ObsidianTFile, fn: (data: string) => string) => {
				const entry = this.files.get(file.path);
				if (!entry) throw missing(file.path);
				const next = fn(entry.content);
				if (next !== entry.content) this.write(file.path, next);
				return next;
			},
			getAbstractFileByPath: (path: string) => this.files.get(path)?.file ?? null,
			getMarkdownFiles: () => [...this.files.values()].map((entry) => entry.file),
			createFolder: async () => {},
			adapter: { exists: async (path: string) => this.files.has(path) },
		};
		const app = {
			vault,
			fileManager: { renameFile: async (file: ObsidianTFile, to: string) => { this.rename(file, to); } },
			workspace: { onLayoutReady: (cb: () => void) => { cb(); } },
			metadataCache: { getFirstLinkpathDest: () => null },
		};
		this.intake = new IntakeModule(
			makeModuleDeps({
				plugin: { app, registerEvent: () => {} } as unknown as Plugin,
				getSettings: () => settings,
				notifications: { notifyError: this.notifyError } as unknown as NotificationManager,
			}),
			{
				fireOnFile: async (file) => {
					this.runs(file.path);
					await this.pipeline(file);
				},
				transcribeUrlToNote: async () => {},
			},
			confirmMs,
		);
	}

	put(path: string, content: string, at = Date.now()): void {
		const entry = this.files.get(path);
		if (entry) {
			Object.assign(entry, { content, at });
			this.handlers.modify?.(entry.file);
			return;
		}
		const file = new TFile(path) as unknown as ObsidianTFile;
		this.files.set(path, { file, content, at });
		this.handlers.create?.(file);
	}

	write(path: string, content: string): void {
		this.put(path, content);
		this.send((peer, at) => peer.receive(path, content, at));
	}

	rename(file: ObsidianTFile, to: string): void {
		const from = file.path;
		const content = this.files.get(from)?.content ?? '';
		this.files.delete(from);
		file.path = to;
		file.name = to.split('/').pop() ?? to;
		this.files.set(to, { file, content, at: Date.now() });
		this.send((peer, at) => {
			peer.files.delete(from);
			peer.receive(to, content, at);
		});
	}

	private send(deliver: (peer: Device, at: number) => void): void {
		const at = Date.now();
		for (const peer of this.peers) setTimeout(() => deliver(peer, at), SYNC_MS);
	}

	/** An edit made before the peer's last write reached this device is concurrent with it. */
	private receive(path: string, content: string, at: number): void {
		const local = this.files.get(path);
		if (!local) return this.put(path, content, at);
		if (this.mode === 'merge' && at <= local.at + SYNC_MS && claimLines(local.content) && claimLines(content)) {
			const lines = [...new Set((claimLines(local.content) + claimLines(content)).split('\n').filter(Boolean))].sort();
			return this.put(path, `---\n${lines.join('\n')}\n---\n${withoutClaims(content)}`, Math.max(at, local.at));
		}
		if (at > local.at || (at === local.at && content > local.content)) this.put(path, content, at);
	}
}

const claimLines = (content: string): string => (content.match(/^synapse-processing-.*\n/gm) ?? []).join('');

describe('one note, several devices', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(AT);
		vi.stubGlobal('window', globalThis);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	async function pair(confirmMs?: number, mode?: SyncMode): Promise<[Device, Device]> {
		const a = new Device(confirmMs, mode);
		const b = new Device(confirmMs, mode);
		a.peers.push(b);
		b.peers.push(a);
		await a.intake.onload();
		await b.intake.onload();
		return [a, b];
	}

	const totalRuns = (...devices: Device[]) => devices.reduce((sum, d) => sum + d.runs.mock.calls.length, 0);

	it('waits long enough for a claim to sync before trusting it', () => {
		expect(CLAIM_CONFIRM_MS).toBeGreaterThan(2 * SYNC_MS);
	});

	it.each<[string, boolean, SyncMode]>([
		['created on one and synced to the other', false, 'newest'],
		['created on one and synced to the other', false, 'merge'],
		['present on both when they start', true, 'newest'],
		['present on both when they start', true, 'merge'],
	])(
		'processes a note once when it is %s (both: %s, sync: %s)',
		async (_name, both, mode) => {
			const [a, b] = await pair(undefined, mode);
			if (both) {
				a.put(NOTE, 'call the dentist');
				b.put(NOTE, 'call the dentist');
			} else {
				a.write(NOTE, 'call the dentist');
			}
			await vi.advanceTimersByTimeAsync(2 * CLAIM_TTL_MS);

			expect(totalRuns(a, b)).toBe(1);
			for (const device of [a, b]) {
				expect([...device.files.keys()]).toEqual(['Done/voice.md']);
				expect(device.files.get('Done/voice.md')?.content).toMatch(/^---\nsynapse-processed: true\n/);
				expect(device.files.get('Done/voice.md')?.content).not.toContain('synapse-processing');
				expect(device.notifyError).not.toHaveBeenCalled();
			}
		},
	);

	it('processes it on both without the wait, which is what the claim prevents', async () => {
		const [a, b] = await pair(0);
		a.put(NOTE, 'call the dentist');
		b.put(NOTE, 'call the dentist');
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		await vi.advanceTimersByTimeAsync(60_000);
		expect(totalRuns(a, b)).toBeGreaterThan(1);
	});

	it('processes a note once when a phase renames it mid-run and keeps writing', async () => {
		const [a, b] = await pair();
		for (const device of [a, b]) {
			device.pipeline = async (file) => {
				device.rename(file, 'Inbox/Call the dentist.md');
				device.write(file.path, `${device.files.get(file.path)?.content}\nenriched`);
				await new Promise((resolve) => setTimeout(resolve, PIPELINE_MS));
			};
		}
		a.write(NOTE, 'call the dentist');
		await vi.advanceTimersByTimeAsync(2 * CLAIM_TTL_MS);
		expect(totalRuns(a, b)).toBe(1);
		expect([...b.files.keys()]).toEqual(['Done/Call the dentist.md']);
	});

	it('hands a note that fails on one device to the other', async () => {
		const [a, b] = await pair();
		a.pipeline = async () => { throw new Error('no transcription path'); };
		a.write(NOTE, 'call the dentist');
		await vi.advanceTimersByTimeAsync(2 * CLAIM_TTL_MS);
		expect(b.runs).toHaveBeenCalledTimes(1);
		expect([...a.files.keys()]).toEqual(['Done/voice.md']);
	});

	it('stops after each device has failed once, until the note is edited', async () => {
		const [a, b] = await pair();
		for (const device of [a, b]) device.pipeline = async () => { throw new Error('offline'); };
		a.write(NOTE, 'call the dentist');
		await vi.advanceTimersByTimeAsync(5 * CLAIM_TTL_MS);
		expect(a.runs).toHaveBeenCalledTimes(1);
		expect(b.runs).toHaveBeenCalledTimes(1);
		expect(a.files.get(NOTE)?.content).toBe('call the dentist');

		a.write(NOTE, 'call the dentist today');
		await vi.advanceTimersByTimeAsync(CLAIM_TTL_MS);
		expect(totalRuns(a, b)).toBeGreaterThan(2);
	});

	it.each([5, 20])('ends the retries when both fail and notes settle for %s s', async (settleSeconds) => {
		const [a, b] = await pair();
		for (const device of [a, b]) {
			device.settings.intake.settleSeconds = settleSeconds;
			device.pipeline = async () => { throw new Error('offline'); };
		}
		a.write(NOTE, 'call the dentist');
		await vi.advanceTimersByTimeAsync(5 * CLAIM_TTL_MS);
		expect(a.runs).toHaveBeenCalledTimes(1);
		expect(b.runs).toHaveBeenCalledTimes(1);
	});

	it('processes a note once when an edit on the other device erases the claim during the wait', async () => {
		const [a, b] = await pair();
		a.write(NOTE, 'call');
		await vi.advanceTimersByTimeAsync(6500);
		expect(claimLines(a.files.get(NOTE)?.content ?? '')).not.toBe('');
		b.write(NOTE, 'call the dentist');
		await vi.advanceTimersByTimeAsync(2 * CLAIM_TTL_MS);
		expect(totalRuns(a, b)).toBe(1);
		expect(a.files.get('Done/voice.md')?.content).toContain('call the dentist');
	});

	it('claims the note again when sync erased the claim but not the text', async () => {
		const device = new Device();
		await device.intake.onload();
		let claimAtRun = '';
		device.pipeline = async (file) => { claimAtRun = claimLines(device.files.get(file.path)?.content ?? ''); };
		device.put(NOTE, 'call the dentist');
		await vi.advanceTimersByTimeAsync(10_000);
		device.put(NOTE, 'call the dentist');
		await vi.advanceTimersByTimeAsync(60_000);
		expect(device.runs).toHaveBeenCalledTimes(1);
		expect(claimAtRun).not.toBe('');
	});

	it('waits for a note edited during the claim wait to settle again', async () => {
		const device = new Device();
		await device.intake.onload();
		device.put(NOTE, 'draft');
		await vi.advanceTimersByTimeAsync(19_000);
		device.put(NOTE, (device.files.get(NOTE)?.content ?? '').replace('draft', 'draft half-typed senten'));
		await vi.advanceTimersByTimeAsync(3000);
		expect(device.runs).not.toHaveBeenCalled();
		device.put(NOTE, (device.files.get(NOTE)?.content ?? '').replace('senten', 'sentence'));
		await vi.advanceTimersByTimeAsync(4000);
		expect(device.runs).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(device.runs).toHaveBeenCalledTimes(1);
	});

	it('takes over once the claim of a device that stopped mid-run expires', async () => {
		const device = new Device();
		await device.intake.onload();
		device.put(NOTE, withClaim('call the dentist', { device: 'gone', at: AT }));
		await vi.advanceTimersByTimeAsync(CLAIM_TTL_MS - 1000);
		expect(device.runs).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(device.runs).toHaveBeenCalledTimes(1);
	});

	it('drops a claimed note quietly when it is unloaded or the note goes away during the wait', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const unloaded = new Device();
		await unloaded.intake.onload();
		unloaded.put(NOTE, 'call the dentist');
		await vi.advanceTimersByTimeAsync(6000);
		unloaded.intake.onunload();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(unloaded.runs).not.toHaveBeenCalled();

		const moved = new Device();
		await moved.intake.onload();
		moved.put(NOTE, 'call the dentist');
		await vi.advanceTimersByTimeAsync(6000);
		moved.files.delete(NOTE);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(moved.runs).not.toHaveBeenCalled();
		expect(moved.notifyError).not.toHaveBeenCalled();
	});
});
