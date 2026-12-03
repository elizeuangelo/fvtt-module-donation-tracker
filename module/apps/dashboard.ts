import * as API from '../api.js';
import { getSetting, MODULE_ID, PATH } from '../settings.js';
import {
	formatLocalTime,
	parseAmount,
	parseCSV,
	parseTime,
	parseUtcDate,
	readFile,
	toDatetimeLocal,
} from '../utils.js';
import { CURRENCIES, DTConfig } from './config.js';
import { LoginApp } from './login.js';

/** The code shown in place of `{{code}}` when previewing the login email. */
const SAMPLE_CODE = 'A1b2C3';

function explain(err: unknown, fallback: string) {
	return err instanceof API.ApiError ? err.message : fallback;
}

export class Dashboard extends Application {
	static override get defaultOptions() {
		return foundry.utils.mergeObject(super.defaultOptions, {
			id: 'dt-dashboard',
			title: `Donation Tracker - Dashboard`,
			classes: ['sheet', 'donation-tracker'],
			template: `${PATH}/templates/dashboard.hbs`,
			tabs: [{ navSelector: '.tabs[data-group=primary]', contentSelector: 'form' }],
			filters: [
				{ inputSelector: 'input[name="filter-members"]', contentSelector: '#members' },
				{ inputSelector: 'input[name="filter-donations"]', contentSelector: '#donations' },
			],
			width: 970,
			height: 'auto',
		}) as FormApplicationOptions;
	}

	/**
	 * Shows the dashboard: the one already open, redrawn and brought to the front, or a new one.
	 */
	static open() {
		const open = Object.values(ui.windows).find((app): app is Dashboard => app instanceof Dashboard);
		// Forcing a render also restores the window and brings it to the front.
		return (open ?? new Dashboard()).render(true);
	}

	/** Every Foundry user with a linked email or a special membership, as the server sees them. */
	members: API.AdminMember[] = [];
	/** Emails that logged in but are linked to nobody. */
	unlinked: API.AdminEmail[] = [];
	/** Every donation, from Ko-fi and entered by hand. */
	donations: API.DonationRecord[] = [];
	baseCurrency = 'USD';
	emailTemplate: API.EmailTemplate | null = null;
	/** What is typed in the email template fields and not saved yet. */
	#emailDraft: { subject: string; html: string } | null = null;
	#loaded = false;
	#uploadOffered = false;

	async refreshData(target?: HTMLElement, force = false) {
		if (target) target.querySelector('i')?.classList.add('fa-spin');
		await game.membership.refresh(force);
		try {
			const [members, donations] = await Promise.all([API.adminMembers(), API.adminDonations()]);
			this.members = members.members;
			this.unlinked = members.unlinked;
			this.donations = donations.donations;
			this.baseCurrency = donations.baseCurrency;
		} catch (err) {
			ui.notifications.error(explain(err, 'Could not load the dashboard data'));
		}
		if (API.checkPermission('admin')) {
			this.emailTemplate = await API.emailTemplate().catch(() => this.emailTemplate);
		}
		this.#loaded = true;
		if (target) target.querySelector('i')?.classList.remove('fa-spin');
	}

	/**
	 * Loads the data again from the server and redraws, so the tables show what is stored.
	 */
	async reload() {
		await this.refreshData(undefined, true);
		this.render();
	}

	findDonation(source: string, id: string) {
		return this.donations.find((donation) => donation.source === source && donation.id === id);
	}

	userName(foundryUserId: string) {
		return game.users.get(foundryUserId)?.name ?? '<unknown>';
	}

	viewMember(el: HTMLElement) {
		const { entry: id, email } = el.dataset as { entry?: string; email?: string };
		// A member is a Foundry user with all their emails; an unlinked email stands alone.
		const entries = this.donations.filter((d) => (id ? d.foundryUserId === id : d.email === email));
		const formatMoney = (value: number) =>
			value.toLocaleString('en-US', { style: 'currency', currency: this.baseCurrency });
		// Same rules as the dashboard totals: net of refunds, without donations that cannot be converted.
		const converted = entries.map((e) => e.baseAmount).filter((value): value is number => value !== null);
		const total = formatMoney(converted.reduce((sum, value) => sum + value, 0));
		const uncounted = entries.length - converted.length;
		const donations = [...entries]
			.sort((a, b) => b.timestamp - a.timestamp)
			.map((e) => ({
				...e,
				timestamp: formatLocalTime(e.timestamp),
				source: e.source === 'kofi' ? 'Kofi Webhook' : 'Manual',
			}));
		return new Dialog(
			{
				title: `Member: ${id ? this.userName(id) : email}`,
				content: Handlebars.compile(/*html*/ `
                <table>
                    <thead>
                        <tr>
                            <th>Timestamp</th>
                            <th>Email</th>
                            <th>Amount</th>
                            <th>Currency</th>
                            <th>Source</th>
                            <th>Comment</th>
                        </tr>
                    </thead>
                    <tbody style="text-align: center">
                        {{#each donations}}
                        <tr>
                            <td>{{timestamp}}</td>
                            <td title="{{email}}">{{email}}</td>
                            <td>{{amount}}</td>
                            <td>{{currency}}</td>
                            <td>{{source}}</td>
                            <td style="max-width:250px;" title="{{comment}}">{{comment}}</td>
                        </tr>
                        {{/each}}
                    </tbody>
                    <tfoot style="text-align: center">
                        <tr>
                            <th>Total</th>
                            <th colspan="5">
                                {{total}}
                                {{#if uncounted}}(+ {{uncounted}} without an exchange rate, not counted){{/if}}
                            </th>
                        </tr>
                    </tfoot>
                </table>
            `)(
					{ donations, total, uncounted },
					{
						allowProtoMethodsByDefault: true,
						allowProtoPropertiesByDefault: true,
					},
				),
				default: 'ok',
				close: () => null,
				render: (html) => {},
				buttons: {
					ok: {
						icon: `<i class="fas fa-eye"></i>`,
						label: 'Ok',
					},
				},
			},
			{ width: 760, classes: ['dialog', 'donation-tracker'] },
		).render(true);
	}

	specialMembership(el: HTMLElement) {
		const id = el.dataset.entry as string;
		const name = this.userName(id);
		const levels = game.membership.membershipsInfo.levels;
		if (levels.length === 0) return ui.notifications.error('Configure the membership levels first');
		const current = this.members.find((m) => m.foundryUserId === id)?.specialMembership;
		const date = current?.expiresAt ? toDatetimeLocal(current.expiresAt) : '';
		const membership = levels.map((m) => ({
			name: m.name,
			id: m.id,
			selected: current?.level === m.id,
		}));

		return new Dialog({
			title: `Special Membership: ${name}`,
			content: Handlebars.compile(/*html*/ `
                <form>
                    <div class="form-group">
                        <label>Membership</label>
                        <select name="membership">
                            {{#each membership}}
                            <option value="{{id}}" {{#if selected}}selected{{/if}}>{{name}}</option>
                            {{/each}}
                        </select>
                    </div>
                    <div class="form-group">
                        <label>Expires in</label>
                        <input type="datetime-local" name="timestamp" value="{{date}}" required>
                    </div>
                </form>
            `)({ date, membership }),
			default: 'set',
			close: () => null,
			render: () => {},
			buttons: {
				set: {
					icon: '<i class="fas fa-save"></i>',
					label: 'Set',
					callback: (html: JQuery<HTMLElement>) => {
						const form = html[0].querySelector('form') as HTMLFormElement;
						const data = new FormData(form);

						if (form.checkValidity() === false) {
							throw new Error('Invalid date');
						}

						const exp = new Date(data.get('timestamp') as string).getTime();
						const level = data.get('membership') as string;

						API.setSpecialMembership(id, level, exp)
							.then(async () => {
								ui.notifications.info(`New minimum membership status set for user ${name}`);
								await this.reload();
							})
							.catch((err) => ui.notifications.error(explain(err, 'Failed to set the special membership')));
					},
				},
				remove: {
					icon: '<i class="fas fa-trash"></i>',
					label: 'Remove',
					callback: async () => {
						try {
							await API.removeSpecialMembership(id);
							ui.notifications.info(`Membership from user ${name} removed`);
						} catch (err) {
							// Nothing to remove is as good as removed.
							if (!(err instanceof API.ApiError && err.status === 404)) {
								ui.notifications.error(explain(err, 'Failed to remove the special membership'));
							}
						}
						await this.reload();
					},
				},
			},
		}).render(true);
	}

	/**
	 * Chooses which Foundry user each email counts for, or none.
	 */
	manageLinks(el: HTMLElement) {
		const { entry: id, email } = el.dataset as { entry?: string; email?: string };
		const emails = id
			? (this.members.find((m) => m.foundryUserId === id)?.emails.map((e) => e.email) ?? [])
			: [email!];
		if (emails.length === 0) return ui.notifications.info('This user has no email linked');
		const users = game.users.filter(() => true).map((user) => ({ id: user.id, name: user.name }));
		// A link can point at a user that is not in this world any more.
		if (id && !users.some((user) => user.id === id)) users.push({ id, name: `<unknown> (${id})` });

		return new Dialog({
			title: 'Email Links',
			content: Handlebars.compile(/*html*/ `
                <p class="notes">Donations made with an email count for the user it is linked to.</p>
                <form>
                    {{#each emails}}
                    <div class="form-group">
                        <label title="{{this}}">{{this}}</label>
                        <select name="link" data-email="{{this}}">
                            <option value="">&lt;nobody&gt;</option>
                            {{#each ../users}}
                            <option value="{{id}}" {{#if (eq id ../../current)}}selected{{/if}}>{{name}}</option>
                            {{/each}}
                        </select>
                    </div>
                    {{/each}}
                </form>
            `)({ emails, users, current: id ?? '' }),
			default: 'save',
			close: () => null,
			render: () => {},
			buttons: {
				save: {
					icon: '<i class="fas fa-save"></i>',
					label: 'Save',
					callback: async (html: JQuery<HTMLElement>) => {
						const changes = [...html[0].querySelectorAll<HTMLSelectElement>('select[name=link]')]
							.map((select) => ({ email: select.dataset.email!, to: select.value || null }))
							.filter((change) => change.to !== (id ?? null));
						if (changes.length === 0) return;
						try {
							for (const change of changes) await API.setLink(change.email, change.to);
							ui.notifications.info(`${changes.length} email link(s) changed`);
						} catch (err) {
							ui.notifications.error(explain(err, 'Failed to change the email link'));
						}
						await this.reload();
					},
				},
			},
		}).render(true);
	}

	async addDonation(
		_el: HTMLElement,
		entry = {
			new: true,
			id: randomID(),
			timestamp: Date.now(),
			email: '',
			currency: this.baseCurrency,
			amount: '1.00',
			comment: '',
		},
	) {
		return new Dialog({
			title: `Donation: ${entry.id}`,
			content: Handlebars.compile(/*html*/ `
                <form autocomplete="off">
                    <div class="form-group">
                        <label>Timestamp</label>
                        <input type="datetime-local" name="timestamp" value="{{timestamp}}" required>
                    </div>
                    <div class="form-group">
                        <label>Email</label>
                        <input type="text" name="email" value="{{email}}" pattern="[a-zA-Z0-9.!#$%&'*+/=?^_\`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*" placeholder="<anonymous>">
                    </div>
                    <div class="form-group">
                        <label>Amount</label>
                        <input type="number" name="amount" step="0.01" value="{{amount}}" required>
                    </div>
                    <div class="form-group">
                        <label>Currency</label>
                        <select name="currency">
                            {{#each currency}}
                            <option value="{{id}}" {{#if (eq id ../selected)}}selected{{/if}}>{{name}}</option>
                            {{/each}}
                        </select>
                    </div>
                    <div class="form-group">
                        <label>Comment</label>
                        <textarea name="comment" rows="6">{{comment}}</textarea>
                    </div>
                </form>
            `)(
				{
					...entry,
					// A donation imported in another currency must keep it when edited or refunded.
					currency: CURRENCIES.some((c) => c.id === entry.currency)
						? CURRENCIES
						: [...CURRENCIES, { id: entry.currency, name: entry.currency }],
					selected: entry.currency,
					timestamp: toDatetimeLocal(entry.timestamp),
				},
				{
					allowProtoMethodsByDefault: true,
					allowProtoPropertiesByDefault: true,
				},
			),
			default: 'ok',
			close: () => null,
			render: () => {},
			buttons: {
				ok: {
					icon: '<i class="fas fa-check"></i>',
					label: entry.new ? 'Create' : 'Update',
					callback: (html) => {
						const form = html[0].querySelector('form') as HTMLFormElement;
						const data = new FormData(form);
						if (form.checkValidity() === false) {
							const emailRgx = /^[a-zA-Z0-9.!#$%&'*+/=?^_\`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*$/;
							if (!(data.get('email') as string).match(emailRgx)) {
								throw new Error('Invalid email');
							}
							throw new Error('Invalid form');
						}
						entry.timestamp = new Date(data.get('timestamp') as string).getTime();
						entry.email = (data.get('email') as string).trim().toLowerCase();
						entry.currency = data.get('currency') as string;
						entry.amount = (+(data.get('amount') as string)).toFixed(2);
						entry.comment = data.get('comment') as string;

						const entryData: API.Donation = {
							id: entry.id,
							timestamp: entry.timestamp,
							email: entry.email,
							currency: entry.currency,
							amount: entry.amount,
							comment: entry.comment,
						};

						const action = entry.new ? 'create' : 'update';
						(entry.new
							? API.addDonations([entryData]).then((added) => added[0] === true)
							: API.modifyDonations([entryData]).then((changed) => changed.length > 0)
						)
							.then(async (saved) => {
								if (!saved) {
									ui.notifications.error(`Failed to ${action} donation entry`);
									return;
								}
								ui.notifications.info(`Donation ${entry.new ? 'created' : 'modified'}`);
								await this.reload();
							})
							.catch((err) => ui.notifications.error(explain(err, `Failed to ${action} donation entry`)));
					},
				},
			},
		}).render(true);
	}

	async modifyDonation(el: HTMLElement) {
		const { id } = el.parentElement!.dataset as { id: string };
		const entry = this.findDonation('manual', id);
		if (!entry) return ui.notifications.error('Donation not found, please refresh the dashboard');
		return this.addDonation(el, {
			new: false,
			id: entry.id,
			timestamp: entry.timestamp,
			email: entry.email,
			currency: entry.currency,
			amount: entry.amount,
			comment: entry.comment,
		});
	}

	async refundDonation(el: HTMLElement) {
		const { id, type, remaining } = el.parentElement!.dataset as { id: string; type: string; remaining?: string };
		const entry = this.findDonation(type, id);
		if (!entry) return ui.notifications.error('Donation not found, please refresh the dashboard');
		// After a partial refund, only what is left can be refunded.
		const left = Number(remaining);
		const amount = Number.isFinite(left) && left > 0 ? left : +entry.amount;

		return this.addDonation(el, {
			new: true,
			id: randomID(),
			timestamp: Date.now(),
			email: entry.email,
			currency: entry.currency,
			amount: (-amount).toFixed(2),
			// The donation is named by its minute in UTC, which the table uses to find it again.
			comment: `Refunded: ${new Date(entry.timestamp).toISOString().slice(0, 16)}Z`,
		});
	}

	async removeDonation(el: HTMLElement) {
		const { id } = el.parentElement!.dataset as { id: string };
		const entry = this.findDonation('manual', id);
		if (!entry) return ui.notifications.error('Donation not found, please refresh the dashboard');
		const escape = Handlebars.escapeExpression;
		const confirm = await Dialog.confirm({
			title: 'Confirm Deletion',
			content: `<p style="text-align:center">Are you sure you want to delete the donation of <b>${escape(entry.amount)} ${escape(entry.currency)}</b> from <b>${escape(entry.email || '<anonymous>')}</b>?</p>`,
		});
		if (!confirm) return;
		try {
			const [success] = await API.deleteDonations([id]);
			if (!success) ui.notifications.error('The donation was already removed');
		} catch (err) {
			ui.notifications.error(explain(err, 'Failed to delete the donation'));
		}
		await this.reload();
	}

	async importKofiCSV() {
		function matchPaymentCSV(headers: string[]) {
			const target = [
				'DateTime (UTC)',
				'From',
				'Message',
				'Item',
				'Received',
				'Currency',
				'TransactionType',
				'BuyerEmail',
			];
			return target.every((v) => headers.includes(v));
		}
		const existing = this.donations;
		// Same donor, amount and currency within twelve hours of a donation already on record.
		const isDuplicate = (donation: API.Donation) =>
			existing.some(
				(d) =>
					Math.abs(donation.timestamp - d.timestamp) < 43_200_000 &&
					donation.email === d.email &&
					+d.amount === +donation.amount &&
					d.currency === donation.currency,
			);
		function previewTable(donations: API.Donation[]) {
			return Dialog.prompt({
				title: 'Import Preview',
				options: { height: 'auto', width: 820, classes: ['dialog', 'donation-tracker'] },
				content: /*html*/ Handlebars.compile(`
                    <div class="table">
                        <table>
                            <thead>
                                <tr>
                                    <th>Include</th>
                                    <th>Timestamp</th>
                                    <th>Email</th>
                                    <th>Amount</th>
                                    <th>Currency</th>
                                    <th>Comment</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody style="text-align: center">
                                {{#each donations}}
                                <tr {{#if duplicate}}class="duplicate"{{/if}}>
                                    <td><input type="checkbox" {{#unless duplicate}}checked{{/unless}} data-entry="{{@index}}"></td>
                                    <td>{{timestamp}}</td>
                                    <td style="font-weight:bold">{{email}}</td>
                                    <td>{{amount}}</td>
                                    <td>{{currency}}</td>
                                    <td style="max-width:240px;" title="{{comment}}">{{comment}}</td>
                                    <td>{{#if duplicate}}<i class="fa fa-info-circle" title="This item is possibly a duplicate. A similar donation was found on the donations table."></i>{{/if}}</td>
                                </tr>
                                {{/each}}
                            </tbody>
                        </table>
                    </div>
                `)({
					donations: donations.map((d) => ({
						...d,
						timestamp: formatLocalTime(d.timestamp),
						email: d.email || '<anonymous>',
						duplicate: isDuplicate(d),
					})),
				}),
				label: 'Add Donations',
				rejectClose: false,
				callback: (html) => [...html.find('input:checked')].map((i) => +i.dataset.entry!),
			});
		}
		const data = await readFile();
		if (typeof data?.data !== 'string') {
			ui.notifications.error('Bad file. Only text files can be parsed into CSV');
			return;
		}
		const { headers, rows } = parseCSV(data.data);
		if (!matchPaymentCSV(headers)) {
			ui.notifications.error('The CSV does not match a Kofi Payment CSV');
			return;
		}
		const parsed = rows.map((d) => ({
			id: randomID(),
			// The export gives the time in UTC, without saying so in the value itself.
			timestamp: parseUtcDate(d['DateTime (UTC)']),
			email: d['BuyerEmail'].trim().toLowerCase(),
			currency: d['Currency'].trim().toUpperCase(),
			// Amounts can have thousands separators, such as "1,000.00".
			value: parseAmount(d['Received']),
			comment: `${d.TransactionType}${d.Item ? ` (${d.Item})` : ''}${d.From ? ` [${d.From}]` : ''}${
				d.Message ? `: ${d.Message}` : ''
			}`,
		}));
		const unreadable = parsed.filter((d) => !Number.isFinite(d.timestamp) || !Number.isFinite(d.value));
		if (unreadable.length) {
			ui.notifications.warn(`${unreadable.length} rows of the CSV were skipped: their date or amount could not be read`);
		}
		// Rows without money received, such as free follows, are not donations.
		const additions: API.Donation[] = parsed
			.filter((d) => Number.isFinite(d.timestamp) && d.value > 0)
			.map(({ value, ...d }) => ({ ...d, amount: value.toFixed(2) }))
			.sort((a, b) => b.timestamp - a.timestamp);
		const include = await previewTable(additions);
		if (!include || include.length === 0) return;
		const add = include.map((i) => additions[i]);
		let res: boolean[];
		try {
			res = await API.addDonations(add);
		} catch (err) {
			ui.notifications.error(explain(err, 'Failed to import the donations'));
			return;
		}
		const conclusion = add.filter((_e, idx) => res[idx]);

		ui.notifications.info(`${conclusion.length} donations created`);
		await this.reload();
		return conclusion;
	}

	// ----------------------------- Server tab ----------------------------- //

	/** The template as typed in the fields, falling back to what the server has. */
	emailFields() {
		return this.#emailDraft ?? { subject: this.emailTemplate?.subject ?? '', html: this.emailTemplate?.html ?? '' };
	}

	async saveEmailTemplate() {
		try {
			this.emailTemplate = await API.saveEmailTemplate(this.emailFields());
			this.#emailDraft = null;
			ui.notifications.info('Login email saved');
			this.render();
		} catch (err) {
			ui.notifications.error(explain(err, 'Failed to save the login email'));
		}
	}

	/**
	 * Sends what is in the fields, saved or not, to the admin's own email.
	 */
	async testEmailTemplate(el: HTMLElement) {
		(el as HTMLButtonElement).disabled = true;
		try {
			const { sentTo } = await API.testEmailTemplate(this.emailFields());
			ui.notifications.info(`Test email sent to ${sentTo}`);
		} catch (err) {
			ui.notifications.error(explain(err, 'Failed to send the test email'), { permanent: true });
		} finally {
			(el as HTMLButtonElement).disabled = false;
		}
	}

	async resetEmailTemplate() {
		const confirm = await Dialog.confirm({
			title: 'Reset Login Email',
			content: `<p style="text-align:center">Go back to the server's default login email?</p>`,
			defaultYes: false,
		});
		if (!confirm) return;
		try {
			this.emailTemplate = await API.resetEmailTemplate();
			this.#emailDraft = null;
			ui.notifications.info('Login email reset to the default');
			this.render();
		} catch (err) {
			ui.notifications.error(explain(err, 'Failed to reset the login email'));
		}
	}

	previewEmailTemplate() {
		const { subject, html } = this.emailFields();
		const fill = (text: string) => text.replace(/\{\{\s*code\s*\}\}/g, SAMPLE_CODE);
		const frame = document.createElement('iframe');
		// Sandboxed: the template is shown as the mail client would, without running anything in it.
		frame.setAttribute('sandbox', '');
		frame.srcdoc = fill(html);
		frame.style.cssText = 'width:100%;height:420px;border:1px solid #888;background:white';
		return new Dialog(
			{
				title: `Preview: ${fill(subject)}`,
				content: '<div class="dt-email-preview"></div>',
				default: 'ok',
				close: () => null,
				render: (html) => (html as JQuery)[0].querySelector('.dt-email-preview')?.append(frame),
				buttons: { ok: { icon: '<i class="fas fa-check"></i>', label: 'Ok' } },
			},
			{ width: 640, classes: ['dialog', 'donation-tracker'] },
		).render(true);
	}

	/**
	 * What versions before 2 kept in this world and its users, and the server now keeps.
	 */
	foundryData() {
		const users = game.users.filter(() => true);
		const settings = getSetting('membershipLevels');
		const registrations = users
			.map((user) => ({ foundryUserId: user.id, registeredAt: user.getFlag(MODULE_ID, 'registeredAt') as number }))
			.filter((entry) => typeof entry.registeredAt === 'number' && entry.registeredAt > 0);
		const specialMemberships = users
			.map((user) => {
				const flag = user.getFlag(MODULE_ID, 'special-membership') as { exp?: number; membership?: string } | null;
				return { foundryUserId: user.id, level: flag?.membership ?? '', expiresAt: flag?.exp ?? 0 };
			})
			.filter((entry) => entry.level && entry.expiresAt > Date.now());
		return { settings, registrations, specialMemberships };
	}

	/**
	 * Uploads this world's membership settings, registration dates and special memberships to
	 * the server. Can be repeated: nothing is duplicated.
	 */
	async uploadFoundryData() {
		const { settings, registrations, specialMemberships } = this.foundryData();
		const hasLevels = settings.levels.length > 0;
		let choice: 'all' | 'dates' | null = null;
		await Dialog.wait({
			title: 'Upload Foundry Data',
			content: /*html*/ `
                <p>Before version 2, memberships were configured in this world. The server keeps them now.</p>
                <p>This world has:</p>
                <ul>
                    <li><b>${settings.levels.length}</b> membership levels${hasLevels ? ` (${Handlebars.escapeExpression(settings.baseCurrency)}, ${Handlebars.escapeExpression(settings.period)})` : ''}</li>
                    <li><b>${registrations.length}</b> registration dates</li>
                    <li><b>${specialMemberships.length}</b> special memberships still running</li>
                </ul>
                ${game.membership.cache.configured && hasLevels ? '<p class="notification warning">The server already has membership settings. Uploading everything replaces them.</p>' : ''}
            `,
			default: hasLevels && !game.membership.cache.configured ? 'all' : 'dates',
			close: () => null,
			buttons: {
				...(hasLevels
					? {
							all: {
								icon: '<i class="fas fa-upload"></i>',
								label: 'Upload everything',
								callback: () => void (choice = 'all'),
							},
						}
					: {}),
				dates: {
					icon: '<i class="fas fa-calendar"></i>',
					label: 'Only dates and special memberships',
					callback: () => void (choice = 'dates'),
				},
				cancel: { icon: '<i class="fas fa-times"></i>', label: 'Cancel' },
			},
		});
		if (!choice) return;
		try {
			const report = await API.foundryImport({
				settings: choice === 'all' ? settings : undefined,
				registrations,
				specialMemberships,
			});
			ui.notifications.info(
				`Uploaded: ${report.settings ? 'membership settings, ' : ''}${report.registrations} registration dates and ${report.specialMemberships} special memberships`,
			);
			if (report.skippedSpecialMemberships) {
				ui.notifications.warn(
					`${report.skippedSpecialMemberships} special memberships were skipped: their level does not exist on the server`,
				);
			}
		} catch (err) {
			ui.notifications.error(explain(err, 'Failed to upload the Foundry data'));
		}
		await this.reload();
	}

	// ------------------------------------- //

	protected override _getHeaderButtons(): ApplicationHeaderButton[] {
		const buttons = super._getHeaderButtons();
		buttons.unshift(
			{
				label: 'Refresh',
				class: 'refresh',
				icon: 'fas fa-refresh',
				onclick: async (ev) => {
					await this.refreshData(ev.currentTarget as HTMLElement, true);
					this.render();
				},
			},
			{
				label: 'Account',
				class: 'account',
				icon: 'fas fa-user-pen',
				onclick: () => LoginApp.open(),
			},
		);
		return buttons;
	}

	override activateListeners(html: JQuery<HTMLElement>): void {
		super.activateListeners(html);
		const actions: Record<string, (el: HTMLElement) => void> = {
			'members-config': () => new DTConfig().render(true),
			'view-member': this.viewMember,
			'special-membership': this.specialMembership,
			'manage-links': this.manageLinks,
			'add-donation': this.addDonation,
			'modify-donation': this.modifyDonation,
			'refund-donation': this.refundDonation,
			'remove-donation': this.removeDonation,
			'import-kofi': this.importKofiCSV,
			'email-save': this.saveEmailTemplate,
			'email-test': this.testEmailTemplate,
			'email-preview': this.previewEmailTemplate,
			'email-reset': this.resetEmailTemplate,
			'foundry-upload': this.uploadFoundryData,
		};
		html.find('[data-action]').each((idx, el) =>
			el.addEventListener('click', () => actions[el.dataset.action!].call(this, el)),
		);
		// Typing in the template fields must survive a redraw of the window.
		html.find('[name="email-subject"], [name="email-html"]').on('input', () => {
			this.#emailDraft = {
				subject: html.find('[name="email-subject"]').val() as string,
				html: html.find('[name="email-html"]').val() as string,
			};
		});
		// Enter in a text field must not submit the window's form, which would reload the page.
		html.closest('form').add(html.filter('form')).on('submit', (ev) => ev.preventDefault());
		this.addFilterPeriodsListeners(html);
		this.addSortListeners(html);
	}

	override async getData() {
		if (!this.#loaded) await this.refreshData();
		const membershipLevels = game.membership.membershipsInfo;
		const baseCurrency = this.baseCurrency;
		const formatMoney = (value: number) =>
			value.toLocaleString('en-US', { style: 'currency', currency: baseCurrency });
		const levelName = (id: string | null | undefined) => membershipLevels.levels.find((l) => l.id === id)?.name;
		// Sorting by membership goes by rank, not by name: no level is -1, so below every level.
		const levelRank = (id: string | null | undefined) => membershipLevels.levels.findIndex((l) => l.id === id);
		const canMutate = API.checkPermission('mutate');
		const canAdmin = API.checkPermission('admin');

		const members = this.members
			.map((data) => {
				const user = game.users.get(data.foundryUserId);
				const lastLogin = Math.max(0, ...data.emails.map((e) => e.lastLogin));
				// For users of this world the gamemaster settings apply, as everywhere else.
				const level = user ? (game.membership.userMembership(user) ?? null) : data.level;
				return {
					id: data.foundryUserId,
					name: user?.name ?? '<unknown>',
					last_login: lastLogin > 0 ? formatLocalTime(lastLogin) : 'Never',
					last_login_value: lastLogin,
					email: data.emails.map((e) => e.email).join(', '),
					membership: levelName(level) ?? '<None>',
					membership_rank: levelRank(level),
					// An expired special membership no longer applies, so it is not highlighted.
					special_membership: Boolean(data.specialMembership && !data.specialMembership.expired),
					donated: data.donated,
					donatedAll: data.donatedAll,
					donatedParsed: formatMoney(data.donated),
					donatedAllParsed: formatMoney(data.donatedAll),
					temporaryMembership: data.temporary && level === data.level,
					unlinked: false,
				};
			})
			.sort((a, b) => b.donated - a.donated);
		// Emails that are linked to nobody: listed so an admin can link them.
		const unlinked = this.unlinked.map((data) => ({
			id: '',
			name: '<not linked>',
			last_login: data.lastLogin > 0 ? formatLocalTime(data.lastLogin) : 'Never',
			last_login_value: data.lastLogin,
			email: data.email,
			membership: '-',
			membership_rank: -2,
			special_membership: false,
			donated: 0,
			donatedAll: 0,
			donatedParsed: '-',
			donatedAllParsed: '-',
			temporaryMembership: false,
			unlinked: true,
		}));

		const since = Date.now() - (parseTime(membershipLevels.period) ?? 2_592_000_000);

		const donations = [...this.donations]
			.sort((a, b) => b.timestamp - a.timestamp)
			.map((d) => {
				const value = d.baseAmount;
				return {
					in_period: d.timestamp > since,
					timestamp: formatLocalTime(d.timestamp),
					// How refunds name the donation they refund.
					utc_minute: new Date(d.timestamp).toISOString().slice(0, 16),
					timestamp_value: d.timestamp,
					email: d.email || '_anonymous',
					anonymous: !Boolean(d.email),
					amount: d.amount,
					amount_value: +d.amount,
					// Donations in a currency without a known rate are left out of every total.
					table_amount_value: value ?? 0,
					counted: value !== null,
					// Amounts sort in the base currency, so different currencies compare fairly;
					// one without a known rate sorts by its own amount.
					sort_amount: value ?? +d.amount,
					remaining: +d.amount,
					remaining_text: '',
					can_refund: +d.amount > 0,
					is_refunded: false,
					row_class: '',
					row_title: '',
					currency: d.currency,
					source: d.source === 'kofi' ? 'Kofi Webhook' : 'Manual',
					comment: d.comment,
					last_modified_at: d.lastModifiedAt ? formatLocalTime(d.lastModifiedAt) : '-',
					last_modified_at_value: d.lastModifiedAt ?? 0,
					last_modified_by: d.lastModifiedBy ?? '-',
					mutate: canMutate,
					can_modify: d.source === 'manual' && canMutate,
					id: d.id,
					type: d.source,
				};
			});

		// A refund names the donation it refunds by the minute it was made, in UTC, as in
		// "Refunded: 2023-08-22T13:05". It also has the same donor and currency, and an amount
		// up to what is left of that donation.
		const cents = (value: number) => Math.round(value * 100);
		const rgx = /Refunded: ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2})/;
		donations
			.filter((refund) => refund.amount_value < 0)
			.forEach((refund) => {
				const match = refund.comment.match(rgx);
				if (!match) return;
				const candidates = donations.filter(
					(d) =>
						d.amount_value > 0 &&
						d.utc_minute === match[1] &&
						d.email.toLowerCase() === refund.email.toLowerCase() &&
						d.currency === refund.currency &&
						cents(d.remaining) > 0,
				);
				const refunded =
					candidates.find((d) => cents(d.remaining) === cents(-refund.amount_value)) ?? candidates[0];
				if (refunded) refunded.remaining = Math.max(0, refunded.remaining + refund.amount_value);
			});
		donations.forEach((d) => {
			const isDonation = d.amount_value > 0;
			d.is_refunded = isDonation && cents(d.remaining) <= 0;
			const partial = isDonation && !d.is_refunded && cents(d.remaining) < cents(d.amount_value);
			d.can_refund = isDonation && !d.is_refunded;
			d.remaining_text = d.remaining.toFixed(2);
			d.row_class = [
				d.amount_value < 0 && 'refund',
				d.is_refunded && 'refunded',
				partial && 'partially-refunded',
				!d.counted && 'uncounted',
			]
				.filter(Boolean)
				.join(' ');
			d.row_title = partial ? `Partially refunded: ${d.remaining_text} ${d.currency} left` : '';
		});

		// Totals are net: refunds take their amount back off.
		const total = (list: typeof donations) => {
			const counted = list.filter((d) => d.counted);
			return {
				amount: formatMoney(counted.reduce((sum, d) => sum + d.table_amount_value, 0)),
				count: counted.length,
			};
		};
		const uncounted = donations.filter((d) => !d.counted);
		const allTime = total(donations);
		const lastPeriod = total(donations.filter((d) => d.in_period));

		// The first time an admin opens the dashboard of a world configured before version 2,
		// offer to carry its settings over to the server.
		const foundry = this.foundryData();
		if (canAdmin && !this.#uploadOffered && !game.membership.cache.configured && foundry.settings.levels.length > 0) {
			this.#uploadOffered = true;
			setTimeout(() => this.uploadFoundryData(), 0);
		}

		return {
			members: [...members, ...unlinked],
			donations,
			period: membershipLevels.period,
			canMutate,
			admin: canAdmin,
			email: { ...this.emailFields(), custom: this.emailTemplate?.custom ?? false, unsaved: this.#emailDraft !== null },
			foundry: {
				levels: foundry.settings.levels.length,
				registrations: foundry.registrations.length,
				specialMemberships: foundry.specialMemberships.length,
			},
			summary: {
				membersTotal: members.length,
				membersLastPeriod: members.filter((m) => m.last_login_value > since).length,
				membersDonatedLastPeriod: members.filter((m) => m.donated > 0).length,
				donationsTotal: allTime.amount,
				donationsLength: allTime.count,
				donationsLastPeriod: lastPeriod.amount,
				donationsLastPeriodLength: lastPeriod.count,
				uncountedLength: uncounted.length,
				uncountedCurrencies: [...new Set(uncounted.map((d) => d.currency))].join(', '),
				baseCurrency,
				ratesAvailable: API.serverInfo()?.features.rates ?? true,
			},
		};
	}

	protected updateTableRowVisibility(tr: HTMLTableRowElement) {
		const show = tr.dataset.periodHidden !== 'true' && tr.dataset.searchHidden !== 'true';
		if (show) {
			tr.removeAttribute('hidden');
		} else {
			tr.setAttribute('hidden', '');
		}
	}

	protected updateTableSummary(table: HTMLElement) {
		const rows = [...table.querySelectorAll<HTMLTableRowElement>('tbody tr:not([hidden])')];
		const target = table.closest('.tab')?.querySelector<HTMLElement>('[data-table-total]');
		if (!target) return;
		if (target.dataset.tableTotal === 'count') {
			target.textContent = rows.length.toLocaleString('en-US');
			return;
		}
		// Same rules as the summary totals: net, and without donations that cannot be converted.
		const counted = rows.filter((tr) => tr.dataset.counted !== 'false');
		const total = counted.reduce((sum, tr) => sum + Number(tr.dataset.tableAmount ?? 0), 0);
		const totalParsed = total.toLocaleString('en-US', {
			style: 'currency',
			currency: this.baseCurrency,
		});
		const uncounted = rows.length - counted.length;
		target.textContent = `${totalParsed} (${counted.length.toLocaleString('en-US')})${
			uncounted ? ` + ${uncounted.toLocaleString('en-US')} not counted` : ''
		}`;
	}

	protected override _onSearchFilter(_ev: KeyboardEvent, _query: string, rgx: RegExp, html: HTMLElement): void {
		html.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach((tr) => {
			const show = [...tr.querySelectorAll('td')].some((td) => td.textContent?.match(rgx));
			if (show) tr.dataset.searchHidden = 'false';
			else tr.dataset.searchHidden = 'true';
			this.updateTableRowVisibility(tr);
		});
		this.updateTableSummary(html);
	}

	#filterPeriods = [
		{ name: 'filter-period-members', contentSelector: '#members' },
		{ name: 'filter-period-donations', contentSelector: '#donations' },
	];
	/**
	 * The period chosen in each filter, kept across redraws. By default every member is listed,
	 * and the donations of the configured period, matching the summary below them.
	 */
	#periodChoice: Record<string, string> = {
		'filter-period-members': 'all',
		'filter-period-donations': 'period',
	};
	protected addFilterPeriodsListeners(html: JQuery<HTMLElement>) {
		this.#filterPeriods.forEach(({ name, contentSelector }) => {
			const target = html.find(contentSelector);
			const select = html.find<HTMLSelectElement>(`select[name="${name}"]`);
			select.val(this.#periodChoice[name]);
			select.on('change', (ev) => {
				this.#periodChoice[name] = (ev.currentTarget as HTMLSelectElement).value;
				this._onSelectFilterPeriod(ev, target);
			});
			select.trigger('change');
		});
	}
	protected _onSelectFilterPeriod(event: JQuery.ChangeEvent, target: JQuery<HTMLElement>) {
		const periods: Record<string, string> = {
			period: game.membership.membershipsInfo.period,
			month: '1m',
			month2: '2m',
			month3: '3m',
			month6: '6m',
			year: '1y',
		};
		const value = event.currentTarget.value as string;
		const period = value in periods ? parseTime(periods[value]) : null;
		if (!period) {
			target.find<HTMLTableRowElement>('tbody tr').each((_idx, tr) => {
				tr.dataset.periodHidden = 'false';
				this.updateTableRowVisibility(tr);
			});
			this.updateTableSummary(target[0]);
			return;
		}
		const since = Date.now() - period;
		target.find<HTMLTableRowElement>('tbody tr').each((_idx, tr) => {
			// Milliseconds since the epoch, rather than the local time shown in the row.
			const show = Number(tr.dataset.timestamp) > since;
			if (show) tr.dataset.periodHidden = 'false';
			else tr.dataset.periodHidden = 'true';
			this.updateTableRowVisibility(tr);
		});
		this.updateTableSummary(target[0]);
	}

	/**
	 * How each table is sorted, kept across redraws. A header click sorts by its column; clicking
	 * the same header again reverses the order. These start as the order the rows are built in.
	 */
	#sortChoice: Record<string, { key: string; descending: boolean }> = {
		members: { key: 'donated', descending: true },
		donations: { key: 'timestamp', descending: true },
	};
	protected addSortListeners(html: JQuery<HTMLElement>) {
		Object.keys(this.#sortChoice).forEach((tableId) => {
			const table = html.find<HTMLTableElement>(`table#${tableId}`)[0];
			if (!table) return;
			table.querySelectorAll<HTMLTableCellElement>('th[data-sort]').forEach((th) => {
				th.tabIndex = 0;
				const choose = () => {
					const current = this.#sortChoice[tableId];
					const key = th.dataset.sort!;
					// A new column starts with the largest or latest first for numbers and dates,
					// and from A to Z for text.
					const descending = current.key === key ? !current.descending : th.dataset.sortType === 'number';
					this.#sortChoice[tableId] = { key, descending };
					this.sortTable(table);
				};
				th.addEventListener('click', choose);
				th.addEventListener('keydown', (ev) => {
					if (ev.key !== 'Enter' && ev.key !== ' ') return;
					ev.preventDefault();
					choose();
				});
			});
			this.sortTable(table);
		});
	}
	protected sortTable(table: HTMLTableElement) {
		const { key, descending } = this.#sortChoice[table.id];
		const headers = [...table.querySelectorAll<HTMLTableCellElement>('thead th')];
		const column = headers.findIndex((th) => th.dataset.sort === key);
		headers.forEach((th) => {
			if (!th.dataset.sort) return;
			th.setAttribute('aria-sort', th === headers[column] ? (descending ? 'descending' : 'ascending') : 'none');
		});
		const tbody = table.tBodies[0];
		if (column < 0 || !tbody) return;
		const numeric = headers[column].dataset.sortType === 'number';
		const valueOf = (tr: HTMLTableRowElement) => {
			const td = tr.cells[column];
			return td?.dataset.sortValue ?? td?.textContent?.trim() ?? '';
		};
		const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
		const rows = [...tbody.rows].map((tr) => ({ tr, value: valueOf(tr) }));
		rows.sort((a, b) => {
			const order = numeric ? Number(a.value) - Number(b.value) : collator.compare(a.value, b.value);
			return descending ? -order : order;
		});
		// Moving the rows keeps their listeners and what the filters have hidden.
		tbody.append(...rows.map((row) => row.tr));
	}

	override async close(options?: { force?: boolean } & Record<string, unknown>) {
		return super.close({ ...options, force: true });
	}
}
