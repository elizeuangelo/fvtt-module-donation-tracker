import { Membership } from './membership.js';

export const MODULE_ID = 'donation-tracker';
export const PATH = `modules/${MODULE_ID}`;

const settings = {
	server: {
		scope: 'world',
		config: false,
		type: String,
		default: '',
	},
	donationLinks: {
		scope: 'world',
		config: false,
		type: Array,
		default: [] as { link: string; img: string }[],
	},
	buttonLabel: {
		scope: 'world',
		config: false,
		type: String,
		default: 'My Account',
	},
	/**
	 * The sessions kept by this browser, one per world and Foundry user, so that two people
	 * sharing a browser never see each other's.
	 */
	sessions: {
		scope: 'client',
		config: false,
		type: Object,
		default: {} as Record<string, string>,
	},
	/**
	 * Where versions before 2 kept the browser's single session. It is moved into `sessions`
	 * the first time its owner loads the world, and is not written any more.
	 */
	token: {
		scope: 'client',
		config: false,
		type: String,
		default: '',
	},
	/**
	 * The membership settings as versions before 2 kept them in the world. They now live on the
	 * server; this copy is only read to upload it there, and is left in place as a backup.
	 */
	membershipLevels: {
		scope: 'world',
		config: false,
		type: Object,
		default: {
			baseCurrency: 'USD',
			period: '30 days',
			levels: [],
		} as Membership,
	},
};

export type Settings = typeof settings;

export function getSetting<T extends keyof Settings>(name: T) {
	return game.settings.get(MODULE_ID, name) as unknown as Settings[T]['default'];
}

export function setSetting<T extends keyof Settings>(name: T, value: Settings[T]['default']) {
	return game.settings.set(MODULE_ID, name, value);
}

Hooks.once('setup', () => {
	for (const [key, setting] of Object.entries(settings)) {
		game.settings.register(MODULE_ID, key, setting as unknown as any);
	}
});
