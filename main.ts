import { MembershipAPI } from './module/membership.js';
import { createButton, renderSettings, updateButton } from './module/settings-button.js';
import * as API from './module/api.js';
import './module/settings.js';
import { getSetting } from './module/settings.js';

function log(message: string) {
	console.log(`%cDonation-Tracker %c| ${message}`, 'color:red;font-weight:bold', '');
}

Hooks.once('ready', async () => {
	if (getSetting('server') === '') {
		log('Service is not configured, module entered developer mode');
		game.membership = new MembershipAPI();
		return;
	}

	const status = await API.serverStatus();
	if (status !== 'ok') {
		if (status === 'outdated') {
			log('The server predates version 2.1 of the Donation Tracker API and must be upgraded');
			if (game.user.isGM) {
				ui.notifications.error(
					'Donation Tracker: the server must be upgraded to version 2.1 or later for memberships to work',
					{ permanent: true },
				);
			}
		} else {
			log('Service is offline, nobody has a membership until it is back');
		}
		// Still provide the API (and its ready hook) so modules relying on it keep working.
		game.membership = new MembershipAPI();
		return;
	}

	createButton(ui.sidebar.tabs.settings!.element);
	Hooks.on('renderSettings', renderSettings);
	// The button says "Server Dashboard" to admins, which is only known once the session loads.
	Hooks.on('membershipRefresh', updateButton);
	game.membership = new MembershipAPI();
});
