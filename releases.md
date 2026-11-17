# Patch Notes

## Unreleased

### Version 2: memberships are worked out by the server

Needs Donation Tracker API 2.1 or later. With an older server the module says so and nobody has a membership.

-   Membership levels are calculated on the server. A player's browser only receives each user's level, no longer everyone's donation amounts
-   The membership settings, special memberships and registration dates are kept on the server. An admin opening the dashboard for the first time is offered to upload what this world holds; the dashboard's Server tab can repeat it
-   Logging in ties a session to an email. Which user that email counts for is a link kept on the server: made automatically on the first login, and moved only when its owner asks, shortly after entering an email code
-   Each Foundry user has their own session on a browser, also when several people share it. The session of earlier versions is taken over by the user it belonged to
-   Admins log in with an email code like everyone else; the server decides who is one (`admin grant <email>`). The dashboard has an Account button to reach the login window
-   New setting: when a user has several emails linked, add their donations up or take the email with the highest level
-   Dashboard: emails can be linked to another user or unlinked; emails linked to nobody are listed
-   Dashboard: the login email (subject and HTML) can be edited, previewed, tested by sending it to yourself, and reset, in the Server tab
-   Changing the membership settings needs the `admin` permission on the server, no longer the gamemaster role
-   Gamemasters excluded from donations can log in again, which admins need
-   While the server cannot be reached, `hasPermission` and `userHasPermission` answer `false` for every level name

For modules using `game.membership`:

-   `membership`, `membershipTitle`, `membershipLevel`, `RANKS`, `membershipsInfo`, `hasPermission`, `userMembership`, `userHasPermission`, `refresh`, `ready` and the `membershipReady` hook work as before
-   `cache` now holds `me`, `settings`, `configured` and `members` (a level per user); it no longer holds donations, users or exchange rates
-   New: `userMembershipIsTemporary(user)` and the `membershipRefresh` hook, fired after every refresh
-   `ensuresRegistrationLog()` is kept but does nothing: the server records registrations

### Earlier changes

-   Works with Donation Tracker API 2 (the Rust server); older servers keep working
-   Removed the dashboard's Server tab: updates, restarts and configuration are done on the server itself
-   Fixed modifying, removing and refunding donations from the dashboard
-   Fixed the Ko-fi CSV import: unticked rows are no longer imported, duplicates are detected, times are read as UTC and messages with quotes or line breaks are parsed correctly
-   The dashboard's Refresh button always loads fresh data
-   Editing a donation or a special membership no longer shifts its time by the local time zone
-   Special memberships end at their expiry date instead of one period later
-   `membershipReady` always fires, also when the server cannot be reached (nobody has a membership until it is back)
-   A donation in a currency without an exchange rate no longer breaks the member's total
-   Admin tokens with accented names are read correctly
-   Dashboard totals are always in the configured base currency, also when there are no members, and follow a currency change right away
-   Dashboard totals deduct refunds, like the members' totals, and their counts cover the same donations as their amounts
-   Donations in a currency without an exchange rate are marked in the dashboard and listed under the totals; a warning shows when exchange rates are unavailable
-   Without exchange rates, donations in the base currency still count towards memberships
-   Refunds are matched to the donation with the same donor and currency; partial refunds leave the rest refundable
-   Editing or refunding a donation in a currency outside USD, EUR and GBP keeps its currency
-   The dashboard's time period filter no longer shifts by the local time zone
-   Expired special memberships are no longer highlighted in the dashboard
-   The dashboard shows every time in local time; refund comments mark their UTC time with a `Z`
-   The dashboard's time period filters keep their choice when the dashboard redraws, and offer the configured period, which the donations table now uses by default
-   The members table lists every member by default; its filter is labelled as filtering by last login
-   Members who never logged in show "Never" instead of 1970
-   The member dialog shows the member's total in the base currency
-   The dashboard no longer breaks when the admin token expires while it is open
-   Opening the dashboard again brings the open one to the front instead of opening a second one
-   The Ko-fi CSV import reads amounts with thousands separators and warns about rows it cannot read

## v1.1.0

-   Developer mode implemented
-   Project is now full typescript

## v1.0.0

-   First release
