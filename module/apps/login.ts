import * as API from '../api.js';
import { PATH, getSetting } from '../settings.js';
import { Dashboard } from './dashboard.js';

/**
 * The account window: log in with an email code, see the membership, and decide which Foundry
 * user the email counts for when it is not this one.
 */
export class LoginApp extends Application {
	static override get defaultOptions() {
		return foundry.utils.mergeObject(super.defaultOptions, {
			id: 'dt-login',
			title: `Register your Email`,
			classes: ['sheet', 'donation-tracker-account'],
			template: `${PATH}/templates/login.hbs`,
			tabs: [{ navSelector: '.tabs[data-group=primary]', contentSelector: 'form' }],
			width: 400,
			height: 'auto',
		}) as FormApplicationOptions;
	}

	/**
	 * Shows the account window: the one already open, brought to the front, or a new one.
	 */
	static open() {
		const open = Object.values(ui.windows).find((app): app is LoginApp => app instanceof LoginApp);
		return (open ?? new LoginApp()).render(true);
	}

	email: string | null = null;

	async sendEmail() {
		const typed = (this.element.find('input[name=email]').val() as string | undefined)?.trim().toLowerCase();
		const email = typed || this.email;
		if (!email) return ui.notifications.error('Please enter your email');
		this.email = email;
		const buttons = this.element.find('[data-action=send-email]');
		buttons.prop('disabled', true);
		try {
			await API.requestCode(email);
			this.activateTab('confirmation');
			ui.notifications.info(`Email sent!`);
		} catch (err) {
			const status = err instanceof API.ApiError ? err.status : 0;
			if (status === 400) ui.notifications.error('That does not look like an email address');
			else if (status === 429) ui.notifications.error('Too many emails were requested, please try again later');
			else ui.notifications.error('Some error ocurred when sending the email');
		} finally {
			buttons.prop('disabled', false);
		}
	}

	async confirmCode() {
		const code = this.element.find('input[name=code]').val() as string;
		const btn = this.element.find('#code');
		btn.prop('disabled', true);
		try {
			const { link } = await API.verifyCode(this.email!, code);
			// Loads the session and the membership it gives, then shows the account.
			await game.membership.refresh(true);
			if (link === 'elsewhere') {
				ui.notifications.warn('This email is linked to another user. You can move it to yours below.');
			}
			this.render();
		} catch (err) {
			if (err instanceof API.ApiError && err.status === 401) {
				ui.notifications.error(`The code is incorrect or has expired`);
			} else {
				ui.notifications.error('Some error ocurred when confirming the code');
			}
			btn.prop('disabled', false);
		}
	}

	/**
	 * Makes the logged-in email count for the current Foundry user.
	 */
	async claim() {
		try {
			await API.claimLink();
			await game.membership.refresh(true);
			ui.notifications.info('Your email now counts for this user');
			this.render();
		} catch (err) {
			if (err instanceof API.ApiError && err.status === 403) {
				// Moving an email needs a code entered in the last few minutes.
				ui.notifications.warn('Please log in again to move your email to this user');
				return this.relogin();
			}
			ui.notifications.error('Some error ocurred when linking your email');
		}
	}

	/**
	 * Starts the login over with the same email, to prove it is still theirs.
	 */
	async relogin() {
		this.email = API.getTokenPayload()?.email ?? this.email;
		await API.logout();
		await game.membership.refresh(true);
		this.render();
	}

	async logout() {
		this.email = null;
		await API.logout();
		await game.membership.refresh(true);
		this.render();
	}

	openDashboard() {
		Dashboard.open();
		this.close();
	}

	// ------------------------------------- //

	override activateListeners(html: JQuery<HTMLElement>): void {
		super.activateListeners(html);
		const actions: Record<string, (el: HTMLElement) => void> = {
			'send-email': this.sendEmail,
			'confirm-code': this.confirmCode,
			claim: this.claim,
			relogin: this.relogin,
			logout: this.logout,
			dashboard: this.openDashboard,
			close: () => this.close(),
		};
		html.find('[data-action]').each((idx, el) =>
			el.addEventListener('click', () => actions[el.dataset.action!].call(this, el)),
		);
		if (!API.isValid()) return;
		setTimeout(() => this.activateTab('finish'), 0);
	}

	override async getData() {
		const me = game.membership.cache.me;
		const payload = API.getTokenPayload();
		const loggedIn = API.isValid();
		const linkedTo = me?.foundryUserId ?? null;
		return {
			membership: game.membership.membershipTitle ?? 'None',
			gift: game.membership.userMembershipIsTemporary(),
			email: loggedIn ? (me?.email ?? payload?.email ?? '') : (this.email ?? ''),
			expired: Boolean(payload?.email) && !loggedIn,
			// The email counts for another Foundry user, or for nobody.
			linkedElsewhere: Boolean(loggedIn && me && linkedTo && linkedTo !== game.user.id),
			unlinked: Boolean(loggedIn && me && !linkedTo),
			linkedName: linkedTo ? (game.users.get(linkedTo)?.name ?? 'another user') : null,
			canMoveLink: me?.canMoveLink ?? false,
			admin: API.isAdmin(),
			donation_link: getSetting('donationLinks'),
		};
	}

	override async close(options?: { force?: boolean } & Record<string, unknown>) {
		this.email = null;
		return super.close({ ...options, force: true });
	}
}
