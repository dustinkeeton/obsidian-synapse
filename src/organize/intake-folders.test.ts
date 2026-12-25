import { describe, it, expect } from 'vitest';
import { isIntakeOwnedFolder } from './intake-folders';
import { DEFAULT_SETTINGS } from '../settings';

const intake = (overrides = {}) => ({ ...DEFAULT_SETTINGS.intake, moveWhenDone: 'Processed', ...overrides });

describe('isIntakeOwnedFolder', () => {
	it.each([
		['Inbox', true],
		['Inbox/_captured', true],
		['Inbox/Phone', true],
		['Inbox archive', false],
		['Processed', true],
		['Processed/recipes', false],
		['cooking', false],
	])('%s -> %s', (dir, expected) => {
		expect(isIntakeOwnedFolder(dir, intake())).toBe(expected);
	});

	it('reserves nothing when intake is off or its folders are blank', () => {
		expect(isIntakeOwnedFolder('Inbox', intake({ enabled: false }))).toBe(false);
		expect(isIntakeOwnedFolder('Inbox', intake({ intakeFolder: ' ', moveWhenDone: '' }))).toBe(false);
	});
});
