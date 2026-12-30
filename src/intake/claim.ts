import type { App, TFile } from 'obsidian';
import { randomToken, splitRawFrontmatter } from '../shared';

/**
 * Prefix of the frontmatter key marking a note a device is working on:
 * `synapse-processing-<device id>: <ISO time>`. One key per device, so a sync
 * that merges two devices' edits line by line still leaves valid YAML.
 */
export const SYNAPSE_PROCESSING_PREFIX = 'synapse-processing-';

/** How long a claim holds. Past it the claiming device is taken to have stopped mid-run. */
export const CLAIM_TTL_MS = 30 * 60 * 1000;

/** Wait between writing a claim and trusting it, so a rival device's claim can sync in. */
export const CLAIM_CONFIRM_MS = 15_000;

const DEVICE_ID_KEY = 'synapse-device-id';
const CLAIM_LINE_RE = new RegExp(`^${SYNAPSE_PROCESSING_PREFIX}([0-9a-z]+):[ \\t]*["']?([^\\s"']*)["']?[ \\t]*\\r?(?:\\n|$)`, 'gm');

export interface IntakeClaim {
	device: string;
	/** Epoch ms. */
	at: number;
}

/**
 * The claim that holds the note at `now`: the earliest live one, then the lowest
 * device id, so every device reading the same text names the same holder.
 */
export function claimHolder(content: string, now: number): IntakeClaim | null {
	const live = [...splitRawFrontmatter(content).raw.matchAll(CLAIM_LINE_RE)]
		.map(([, device, time]) => ({ device, at: Date.parse(time) }))
		.filter((claim) => Math.abs(now - claim.at) < CLAIM_TTL_MS)
		.sort((a, b) => a.at - b.at || (a.device < b.device ? -1 : 1));
	return live[0] ?? null;
}

/** Drop `device`'s claim, or every claim. Edits text: a YAML round trip would drop a block that does not parse. */
export function withoutClaims(content: string, device?: string): string {
	const { raw, body } = splitRawFrontmatter(content);
	const cleaned = raw.replace(CLAIM_LINE_RE, (line, owner: string) => (device === undefined || owner === device ? '' : line));
	if (cleaned === raw) return content;
	return /^---\r?\n---\r?\n?$/.test(cleaned) ? body : cleaned + body;
}

/** Replace every claim with this one. */
export function withClaim(content: string, claim: IntakeClaim): string {
	const { raw, body } = splitRawFrontmatter(withoutClaims(content));
	const line = `${SYNAPSE_PROCESSING_PREFIX}${claim.device}: ${new Date(claim.at).toISOString()}`;
	if (!raw) return `---\n${line}\n---\n${body}`;
	const eol = raw.includes('\r\n') ? '\r\n' : '\n';
	return raw.replace(/\r?\n---(\r?\n?)$/, `${eol}${line}${eol}---$1`) + body;
}

/** `loadLocalStorage` / `saveLocalStorage` are typed only from Obsidian 1.8.7, above our minimum version. */
interface LocalStorageApp {
	loadLocalStorage?(key: string): unknown;
	saveLocalStorage?(key: string, value: string): void;
}

/** Id of this device, kept outside the vault so sync never copies it. Lasts one session where storage is missing. */
export function deviceId(app: App): string {
	const storage = app as unknown as LocalStorageApp;
	const saved = storage.loadLocalStorage?.(DEVICE_ID_KEY);
	if (typeof saved === 'string' && /^[0-9a-z]+$/.test(saved)) return saved;
	const id = randomToken();
	storage.saveLocalStorage?.(DEVICE_ID_KEY, id);
	return id;
}

/** Claims notes for this device so devices syncing one vault do not both process them. */
export class IntakeClaims {
	private device: string | null = null;
	private readonly waits = new Map<number, () => void>();
	private stopped = false;

	constructor(private readonly app: App, private readonly confirmMs: number) {}

	/** Ms until the claim another device holds on this content expires; 0 when none does. */
	heldElsewhereFor(content: string): number {
		const now = Date.now();
		const holder = claimHolder(content, now);
		return holder && holder.device !== this.id() ? CLAIM_TTL_MS - (now - holder.at) : 0;
	}

	/** True once disposed: nothing may be claimed or scheduled any more. */
	get disposed(): boolean {
		return this.stopped;
	}

	/** True when this device's claim is on this content and holds the note. */
	heldHere(content: string): boolean {
		return claimHolder(content, Date.now())?.device === this.id();
	}

	/**
	 * Write this device's claim, then wait for sync. Returns at once, writing nothing,
	 * when another device holds the note. False when disposed meanwhile.
	 */
	async claim(file: TFile): Promise<boolean> {
		let written = false;
		await this.app.vault.process(file, (content) => {
			written = !this.stopped && this.heldElsewhereFor(content) === 0;
			return written ? withClaim(content, { device: this.id(), at: Date.now() }) : content;
		});
		if (this.stopped) return false;
		return written && this.confirmMs > 0 ? this.wait() : true;
	}

	/** Remove this device's claim, leaving any other device's. */
	async release(file: TFile): Promise<void> {
		const drop = (content: string) => withoutClaims(content, this.id());
		const content = await this.app.vault.read(file);
		if (drop(content) !== content) await this.app.vault.process(file, drop);
	}

	dispose(): void {
		this.stopped = true;
		for (const [handle, cancel] of this.waits) {
			window.clearTimeout(handle);
			cancel();
		}
		this.waits.clear();
	}

	private id(): string {
		return (this.device ??= deviceId(this.app));
	}

	private wait(): Promise<boolean> {
		return new Promise((resolve) => {
			const handle = window.setTimeout(() => {
				this.waits.delete(handle);
				resolve(true);
			}, this.confirmMs);
			this.waits.set(handle, () => resolve(false));
		});
	}
}
