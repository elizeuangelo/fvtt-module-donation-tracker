import type { Membership } from './membership.js';
import { getSetting, setSetting } from './settings.js';

/**
 * Everything the module asks of the Donation Tracker API (version 2 of its routes).
 *
 * A session belongs to an email. Which Foundry user that email benefits is a link kept by the
 * server, and so are the membership settings and every member's level.
 */

export type Permission = 'query' | 'mutate' | 'admin';

/** An error answered by the server, with the explanation it gave. */
export class ApiError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
		this.name = 'ApiError';
	}
}

export interface ServerInfo {
	name: string;
	version: string;
	api: number;
	features: { kofi: boolean; rates: boolean };
}

/** The logged-in session. */
export interface Me {
	email: string;
	/** The Foundry user this email is linked to; not necessarily the one logged in here. */
	foundryUserId: string | null;
	name: string | null;
	permissions: Permission[];
	registeredAt: number;
	/** Whether the email code was entered recently enough to move the link to another user. */
	canMoveLink: boolean;
}

export interface PublicMember {
	level: string | null;
	/** The level is a registration gift and will lapse. */
	temporary: boolean;
}

export interface Memberships {
	/** False until an admin saves membership settings on the server. */
	configured: boolean;
	settings: Membership;
	members: Record<string, PublicMember>;
}

/** A manual donation as it is sent to the server. */
export interface Donation {
	id: string;
	timestamp: number;
	email: string;
	currency: string;
	amount: string;
	comment: string;
}

/** A donation from either source, as the server lists it for admins. */
export interface DonationRecord {
	id: string;
	source: 'manual' | 'kofi';
	timestamp: number;
	email: string;
	foundryUserId: string | null;
	amount: string;
	currency: string;
	/** The amount in the base currency, or null when its currency has no exchange rate. */
	baseAmount: number | null;
	comment: string;
	lastModifiedAt: number | null;
	lastModifiedBy: string | null;
}

export interface AdminDonations {
	baseCurrency: string;
	donations: DonationRecord[];
}

export interface AdminEmail {
	email: string;
	lastLogin: number;
	registeredAt: number;
	linkedAt: number | null;
}

export interface SpecialMembership {
	level: string;
	expiresAt: number;
	expired: boolean;
	setBy: string;
}

export interface AdminMember {
	foundryUserId: string;
	emails: AdminEmail[];
	level: string | null;
	temporary: boolean;
	donated: number;
	donatedAll: number;
	specialMembership: SpecialMembership | null;
}

export interface AdminMembers {
	baseCurrency: string;
	members: AdminMember[];
	/** Emails that logged in but are not linked to any Foundry user. */
	unlinked: AdminEmail[];
}

export interface EmailTemplate {
	subject: string;
	html: string;
	/** False while the server's default template is in use. */
	custom: boolean;
}

/** What used to live in the world and its users, for the one-time upload to the server. */
export interface FoundryData {
	settings?: Membership;
	registrations?: { foundryUserId: string; registeredAt: number }[];
	specialMemberships?: { foundryUserId: string; level: string; expiresAt: number }[];
}

export interface FoundryImportReport {
	settings: boolean;
	registrations: number;
	specialMemberships: number;
	skippedSpecialMemberships: number;
}

interface TokenData {
	email: string;
	iat: number;
	exp: number;
	/** Only in sessions from versions before 2: the Foundry user that logged in. */
	id?: string;
}

// ------------------------------------------------------------------ session

/** Sessions are kept per world and per Foundry user. */
function sessionKey() {
	return `${(game as any).world?.id ?? 'world'}.${game.user.id}`;
}

export function getToken(): string {
	return getSetting('sessions')?.[sessionKey()] ?? '';
}

export async function setToken(token: string) {
	const sessions = { ...getSetting('sessions') };
	if (token) sessions[sessionKey()] = token;
	else delete sessions[sessionKey()];
	await setSetting('sessions', sessions);
}

function decodeToken(token: string): TokenData | null {
	const parts = token.split('.');
	if (parts.length !== 3) return null;
	try {
		// The payload is base64url-encoded UTF-8, which atob alone does not decode.
		const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
		const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
		return JSON.parse(new TextDecoder().decode(bytes)) as TokenData;
	} catch {
		return null;
	}
}

/**
 * Versions before 2 kept one session per browser. It is adopted by the Foundry user it was
 * made for (or by whoever loads first, when it does not say), and then forgotten.
 */
export async function adoptLegacyToken() {
	const legacy = getSetting('token');
	if (!legacy || getToken()) return;
	const payload = decodeToken(legacy);
	if (!payload || payload.exp * 1000 <= Date.now()) return;
	if (payload.id && payload.id !== game.user.id) return;
	await setToken(legacy);
	await setSetting('token', '');
}

export function getTokenPayload() {
	return decodeToken(getToken());
}

/** Whether there is a session that has not expired. */
export function isValid() {
	const payload = getTokenPayload();
	return Boolean(payload && payload.exp * 1000 > Date.now());
}

export function getEmail() {
	return isValid() ? (getTokenPayload()?.email ?? null) : null;
}

let session: Me | null = null;

/**
 * The session as the server last described it, or null when logged out. It only counts while
 * the stored token is for the same email: the token can change without this page knowing, such
 * as a login in another tab, and the old email's permissions must not carry over to it.
 * Refreshing the token keeps the email, so it keeps the session.
 */
export function currentSession() {
	if (!isValid() || !session) return null;
	const email = getTokenPayload()?.email;
	return email && email.toLowerCase() === session.email.toLowerCase() ? session : null;
}

export function setSession(me: Me | null) {
	session = me;
}

export function permissions(): Permission[] {
	return currentSession()?.permissions ?? [];
}

export function checkPermission(permission: Permission) {
	return permissions().includes(permission);
}

/** Whether the logged-in email has any permission on the server. */
export function isAdmin() {
	return permissions().length > 0;
}

// ------------------------------------------------------------------ requests

function getRoute(route: string) {
	return getSetting('server') + route;
}

async function request<T>(route: string, init: RequestInit = {}): Promise<T> {
	const res = await fetch(getRoute(route), { ...init, headers: { 'DT-Token': getToken() } });
	if (!res.ok) {
		const explanation = await res
			.json()
			.then((body) => (typeof body?.error === 'string' ? body.error : null))
			.catch(() => null);
		throw new ApiError(res.status, explanation ?? `The server answered ${res.status} on ${route}`);
	}
	return (res.status === 204 ? undefined : await res.json()) as T;
}

function send<T>(method: string, route: string, body?: unknown) {
	return request<T>(route, { method, body: body === undefined ? undefined : JSON.stringify(body) });
}

let server: ServerInfo | null = null;

/** What the server said about itself at startup. */
export function serverInfo() {
	return server;
}

/**
 * Finds out whether the configured server can be used: `ok`, `outdated` when it answers but
 * predates version 2 of its routes, or `offline`.
 */
export async function serverStatus(): Promise<'ok' | 'outdated' | 'offline'> {
	try {
		const res = await fetch(getRoute('/info'));
		if (res.ok) {
			server = (await res.json()) as ServerInfo;
			return server.api >= 2 ? 'ok' : 'outdated';
		}
		const check = await fetch(getRoute('/check'));
		return check.ok ? 'outdated' : 'offline';
	} catch {
		return 'offline';
	}
}

// --------------------------------------------------------------------- login

/** Emails a login code. */
export function requestCode(email: string) {
	return send<void>('POST', '/session/login', { email: email.trim().toLowerCase() });
}

/**
 * Exchanges the emailed code for a session, as the current Foundry user. `link` tells what
 * happened to the email's link: `created` and `unchanged` mean it points at this user,
 * `elsewhere` that it belongs to another one and was left alone.
 */
export async function verifyCode(email: string, code: string) {
	const answer = await send<{
		token: string;
		foundryUserId: string | null;
		link: 'created' | 'unchanged' | 'elsewhere';
	}>('POST', '/session/verify', { email: email.trim().toLowerCase(), code: code.trim(), foundryUserId: game.user.id });
	await setToken(answer.token);
	return { foundryUserId: answer.foundryUserId, link: answer.link };
}

/** Extends the session. Returns the new token, or null when there is no session to extend. */
export async function refreshToken() {
	if (!isValid()) return null;
	try {
		const { token } = await send<{ token: string }>('POST', '/session/refresh');
		await setToken(token);
		return token;
	} catch (err) {
		// The server no longer accepts the session: forget it.
		if (err instanceof ApiError && err.status === 401) await logout();
		return null;
	}
}

export async function logout() {
	session = null;
	await setToken('');
}

export function me() {
	return request<Me>('/me');
}

/** Links the session's email to the current Foundry user. */
export function claimLink() {
	return send<{ email: string; foundryUserId: string }>('POST', '/link', { foundryUserId: game.user.id });
}

// --------------------------------------------------------------- memberships

/** Public: the membership settings and every member's level. */
export function memberships() {
	return request<Memberships>('/memberships');
}

export function saveMembershipSettings(settings: Membership) {
	return send<Membership>('PUT', '/settings/membership', settings);
}

/** Every member's level under the given settings, without saving them. */
export function previewMemberships(settings: Membership) {
	return send<{ members: Record<string, PublicMember> }>('POST', '/settings/membership/preview', settings);
}

// --------------------------------------------------------------------- admin

export function adminMembers() {
	return request<AdminMembers>('/admin/members');
}

export function adminDonations() {
	return request<AdminDonations>('/admin/donations');
}

/** Adds donations. The answer has one flag per entry: `false` means its id already existed. */
export function addDonations(entries: Donation[]) {
	return send<boolean[]>('POST', '/admin/donations', entries);
}

/**
 * Changes donations. The answer lists the donations as stored after the change; entries the
 * server could not find are left out.
 */
export function modifyDonations(entries: Donation[]) {
	return send<DonationRecord[]>('PUT', '/admin/donations', entries);
}

/** Deletes donations. The answer has one flag per id: `false` means it did not exist. */
export function deleteDonations(ids: string[]) {
	return send<boolean[]>('DELETE', '/admin/donations', ids);
}

export function setSpecialMembership(foundryUserId: string, level: string, expiresAt: number) {
	return send<unknown>('PUT', `/admin/special-memberships/${encodeURIComponent(foundryUserId)}`, { level, expiresAt });
}

export function removeSpecialMembership(foundryUserId: string) {
	return send<void>('DELETE', `/admin/special-memberships/${encodeURIComponent(foundryUserId)}`);
}

/** Links an email to a Foundry user, or unlinks it with null. */
export function setLink(email: string, foundryUserId: string | null) {
	return send<{ email: string; foundryUserId: string | null }>('PUT', '/admin/links', { email, foundryUserId });
}

export function foundryImport(data: FoundryData) {
	return send<FoundryImportReport>('POST', '/admin/foundry-import', data);
}

// ------------------------------------------------------------ email template

export function emailTemplate() {
	return request<EmailTemplate>('/settings/email');
}

export function saveEmailTemplate(template: { subject: string; html: string }) {
	return send<EmailTemplate>('PUT', '/settings/email', template);
}

/** Goes back to the server's default template. */
export function resetEmailTemplate() {
	return send<EmailTemplate>('DELETE', '/settings/email');
}

/** Sends the template (or the given draft, without saving it) to the caller's own email. */
export function testEmailTemplate(draft?: { subject: string; html: string }) {
	return send<{ sentTo: string }>('POST', '/settings/email/test', draft ?? {});
}
