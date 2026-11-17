import { LoginApp } from './apps/login.js';
import { Dashboard } from './apps/dashboard.js';
import { getSetting } from './settings.js';
import * as API from './api.js';

export function updateButton() {
	const btn = document.getElementById('dt-btn');
	if (!btn) return;

	if (API.isAdmin()) btn.innerHTML = /*html*/ `<i class='fas fa-users-viewfinder'></i> Server Dashboard`;
	else btn.innerHTML = /*html*/ `<i class='fas fa-user-pen'></i> ${Handlebars.escapeExpression(getSetting('buttonLabel'))}`;
}

export function createButton(html: JQuery<HTMLElement>) {
	const btn = $(/*html*/ `<button id="dt-btn"></button>`);
	html.find('#settings-game').append(btn);

	btn.on('click', () => {
		// Admins reach their own account from the dashboard's header.
		if (API.isAdmin()) Dashboard.open();
		else LoginApp.open();
	});

	updateButton();
}

export function renderSettings(setting: Setting, html: JQuery<HTMLElement>) {
	createButton(html);
}
