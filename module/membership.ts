import * as API from './api.js';
import { getSetting } from './settings.js';

export interface MembershipEntry {
	id: string;
	name: string;
	/** Donations within the period needed to reach this level, in the base currency. */
	accrued: number;
	description: string;
}

/**
 * The membership settings. They are kept on the server and changed from the dashboard.
 */
export interface Membership {
	baseCurrency: string;
	/** How far back donations count, such as "30 days" or "3 months". */
	period: string;
	levels: MembershipEntry[];
	/** Level every gamemaster gets. */
	gmLevel?: string;
	/** Gamemasters get `gmLevel` and nothing from donations. */
	gmExclude?: boolean;
	registrationGiftPeriod?: string;
	registrationGiftLevel?: string;
	/** When a user has several emails linked: add their donations up, or take the best one. */
	multipleEmails?: 'sum' | 'highest';
}

/** @hidden */
export const DEFAULT_MEMBERSHIP: Membership = {
	baseCurrency: 'USD',
	period: '30 days',
	levels: [],
};

export interface CacheData {
	/** The logged-in session: its email, the Foundry user it is linked to and its permissions. */
	me: API.Me | null;
	/** The membership settings as configured on the server. */
	settings: Membership | null;
	/** Whether an admin has configured memberships on the server. */
	configured: boolean;
	/** Every member's level by Foundry user id, as the server works it out. */
	members: Record<string, API.PublicMember> | null;
}

/**
 * The Basic Membership API for managing membership levels and permissions.
 * Instantiated on the `game.membership` object.
 *
 * Levels are worked out by the Donation Tracker server from each user's donations. The module
 * only adds what Foundry alone knows: who is a gamemaster.
 */
export class MembershipAPI {
	cache: CacheData = {
		me: null,
		settings: null,
		configured: false,
		members: null,
	};
	#cache_time = 5 * 60 * 1_000;
	#last = null as null | number;
	#refreshPromise: Promise<void> | null = null;

	#resolveUser(user: string | User): User {
		if (typeof user !== 'string') return user;
		if (!game.users.has(user)) {
			throw new Error(`Could not find user "${user}"`);
		}
		return game.users.get(user)!;
	}

	/**
	 * The level of a user, as a position in the configured levels (-1 for none): the level
	 * the server gives them, raised to the gamemaster level for gamemasters.
	 */
	#levelIndex(user: User): number {
		const settings = this.membershipsInfo;
		const index = (id?: string | null) => (id ? settings.levels.findIndex((level) => level.id === id) : -1);
		let level = -1;
		if (user.isGM && settings.gmLevel) level = Math.max(level, index(settings.gmLevel));
		if (!user.isGM || !settings.gmExclude) level = Math.max(level, index(this.cache.members?.[user.id]?.level));
		return level;
	}

	#getUserData(user: string | User): MembershipEntry | null {
		user = this.#resolveUser(user);
		this.refresh();
		return this.membershipsInfo.levels[this.#levelIndex(user)] ?? null;
	}

	/**
	 * Registration is now recorded by the server when an email first logs in, so this does
	 * nothing. It is kept for code written against earlier versions.
	 * @deprecated
	 */
	async ensuresRegistrationLog(): Promise<void> {}

	/**
	 * Represents whether the membershipReady hook has already fired or not
	 * Common use before using this module is checking against game.membership?.ready !== true,
	 * and waiting for the "membershipReady" hook in case its not ready
	 */
	ready = false;

	constructor() {
		this.#start()
			.catch((err) => console.error('Donation-Tracker | Could not load membership data', err))
			.finally(() => {
				// Modules waiting on this hook must not hang when the API is unreachable:
				// in that case everyone simply has no membership until a refresh succeeds.
				console.log('Membership API Ready');
				this.ready = true;
				Hooks.callAll('membershipReady', this);
			});
	}

	async #start() {
		if (this.devMode) return;
		await API.adoptLegacyToken();
		await this.refreshToken().catch((err) => {
			console.warn('Donation-Tracker | Could not refresh the session', err);
		});
		await this.refresh(true);
	}

	// ---------------------------------------- //

	/**
	 * Default Membership levels for Developer Mode.
	 */
	DEVELOPER_LEVELS = ['member', 'benefactor', 'benefactorOfKnowledge'];

	/**
	 * Default Membership for Developer Mode.
	 */
	DEVELOPER_MEMBERSHIP = 'member';

	/**
	 * Default Admin status for Developer Mode.
	 */
	DEVELOPER_IS_ADMIN = false;

	// ---------------------------------------- //

	#devMode = getSetting('server') === '';
	/**
	 * Returns whether the API is in development mode.
	 */
	get devMode(): boolean {
		return this.#devMode;
	}
	/**
	 * Toggles development mode.
	 */
	set devMode(value: boolean) {
		this.#devMode = value;
	}

	/**
	 * Returns whether the user is an admin: logged in with an email that has permissions on
	 * the server.
	 */
	get isAdmin(): boolean {
		if (this.devMode) return this.DEVELOPER_IS_ADMIN;
		return API.isAdmin();
	}

	/**
	 * Returns the membership levels configured.
	 */
	get membershipsInfo(): Membership {
		return this.cache.settings ?? DEFAULT_MEMBERSHIP;
	}

	/**
	 * Returns the member levels ranks.
	 */
	get RANKS(): Record<string, number> {
		const levels = this.devMode ? this.DEVELOPER_LEVELS : this.membershipsInfo.levels.map((e) => e.id);
		return Object.fromEntries([['NONE', -1], ...levels.map((e, idx) => [e, idx])]);
	}

	/**
	 * Returns the user membership ID.
	 */
	get membership(): string | undefined {
		return this.devMode ? this.DEVELOPER_MEMBERSHIP : this.#getUserData(game.user)?.id;
	}

	/**
	 * Returns the user membership name.
	 */
	get membershipTitle(): string | undefined {
		return this.devMode ? 'Developer' : this.#getUserData(game.user)?.name;
	}

	/**
	 * Returns the user membership level rank.
	 */
	get membershipLevel(): number {
		const id = this.devMode ? this.DEVELOPER_MEMBERSHIP : this.#getUserData(game.user)?.id;
		return this.RANKS[id ?? 'NONE'];
	}

	/**
	 * Refreshes the user data accessing the donation-tracker API.
	 * Fires the "membershipRefresh" hook when done.
	 */
	async refresh(force = false): Promise<void> {
		if (this.devMode) return;
		if (!force) {
			const timeDiff = Date.now() - (this.#last || 0);
			if (timeDiff <= this.#cache_time) return;
		}
		if (this.#refreshPromise) return this.#refreshPromise;
		this.#refreshPromise = this.#doRefresh()
			.catch((err) => console.error('Donation-Tracker | Refresh failed', err))
			.finally(() => {
				// Also after a failure, so an unreachable API is retried once per cache period
				// instead of on every membership check.
				this.#last = Date.now();
				this.#refreshPromise = null;
				Hooks.callAll('membershipRefresh', this);
			});
		return this.#refreshPromise;
	}

	async #doRefresh(): Promise<void> {
		// Levels and the session are loaded on their own: one failing must not take the other down.
		const [memberships, me] = await Promise.all([
			API.memberships().catch((err) => {
				console.warn('Donation-Tracker | Could not load the memberships', err);
				return null;
			}),
			this.#loadSession(),
		]);
		if (memberships) {
			this.cache.settings = memberships.settings;
			this.cache.configured = memberships.configured;
			this.cache.members = memberships.members;
		}
		this.cache.me = me;
		API.setSession(me);
	}

	/**
	 * The session as the server sees it: null when logged out, and the last known one when
	 * the server cannot be asked right now.
	 */
	async #loadSession(): Promise<API.Me | null> {
		if (!API.isValid()) return null;
		try {
			return await API.me();
		} catch (err) {
			if (err instanceof API.ApiError && err.status === 401) {
				// The server no longer accepts this session.
				await API.logout();
				return null;
			}
			console.warn('Donation-Tracker | Could not load the session', err);
			return this.cache.me;
		}
	}

	/**
	 * Extends the session by calling the API.
	 * @returns A promise that resolves to the new token, or null when not logged in or in dev mode.
	 */
	async refreshToken(): Promise<string | null> {
		if (this.devMode) return null;
		return API.refreshToken();
	}

	/**
	 * Returns whether the user has a specific permission.
	 * @param key The permission ID or Rank level.
	 */
	hasPermission(key: string | number): boolean {
		const myLevel = this.membershipLevel;
		return myLevel >= this.#rank(key);
	}

	/**
	 * The rank a key stands for. A name that is not a level counts as -1, which everyone
	 * reaches. While the levels themselves are unknown, because the server could not be
	 * reached yet, no name can be reached: being offline must not open everything up.
	 */
	#rank(key: string | number): number {
		if (typeof key !== 'string') return key;
		const ranks = this.RANKS;
		if (key in ranks) return ranks[key];
		return !this.devMode && this.cache.settings === null ? Infinity : -1;
	}

	/**
	 * Retrieves the membership ID for a specified user.
	 *
	 * @param user - The user to get membership for, can be a User object or a user ID string
	 * @returns The membership ID as a string, or undefined if no membership exists
	 */
	userMembership(user: string | User): string | undefined {
		return this.#getUserData(user)?.id;
	}

	/**
	 * Returns whether a user's level is a registration gift, which lapses after a while.
	 *
	 * @param user - The user to check, either as a string ID or User object. Defaults to the current user.
	 */
	userMembershipIsTemporary(user: string | User = game.user): boolean {
		user = this.#resolveUser(user);
		const member = this.cache.members?.[user.id];
		// A gamemaster level standing above the gift is not temporary.
		return Boolean(member?.temporary && member.level && this.#getUserData(user)?.id === member.level);
	}

	/**
	 * Checks if a user has permission at or above a specified rank level.
	 *
	 * @param user - The user to check, either as a string ID or User object
	 * @param key - The rank to check against, either as a string rank name or numeric rank level
	 * @returns True if the user's membership rank is greater than or equal to the specified rank level, false otherwise
	 *
	 * If the user has no membership, they are assigned the 'NONE' rank.
	 * If a string key is provided, it will be converted to its numeric rank value.
	 * If the key is not found in RANKS, it defaults to -1.
	 */
	userHasPermission(user: string | User, key: string | number): boolean {
		const membershipId = this.userMembership(user);
		const userLevel = this.RANKS[membershipId ?? 'NONE'];
		return userLevel >= this.#rank(key);
	}
}
