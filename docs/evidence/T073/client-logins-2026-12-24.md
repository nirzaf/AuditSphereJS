# Logins of client contacts (2026-12-24)

Requirements: section 1 (client role), M1-06 (onboarding outcomes) and scenario AC-06.
Decision D08: "Each contact has a named login with multi-factor, for their own company
only." Register: D-P70 in [the parity record](../../parity/README.md).

## What was missing

Nothing in the application created a client's login. The portal could be used only
after someone wrote the login into the database. The database also accepted one login
for the clients of two companies.

## What changed

- **Activation opens the first login.** When the advance is paid and the engagement is
  activated, the audit liaison gets a login and a sign-in link by e-mail. The liaison
  is the contact who receives the fieldwork requests, otherwise the client's audit
  liaison, otherwise the contact named at conversion, otherwise the main contact. A
  contact without a usable address does not hold up the activation; the reason is
  recorded and the administrator's page shows that nobody has a login.
- **Administrators manage logins** on the page Users & Access: open one for another
  contact or one more engagement, send a new link, end one engagement, or end the
  login with a reason.
- **One link, used once.** The link is valid for seven days and leads to choosing a
  password. A new link replaces every earlier one, and the new password ends every
  sign-in made with the old one. No password is ever sent.
- **One company for each login.** The database refuses a place on an engagement of
  another company. When an address already belongs to another login, the refusal does
  not name the other company.
- **A login follows its contact.** It stops as soon as the contact is no longer active.
  When a contact gets another e-mail address, the old login ends, because the new
  address may belong to another person.
- The client's sign-in page takes the link from the address bar at once and uses it
  only on a click, because some mail programs open links by themselves. After sign-in
  it leads to the client's engagement.

## How the e-mail is sent

The worker sends one e-mail in each pass. It creates the link at that moment; the
database keeps only its digest. Database functions check the login, its contact and
the engagement again just before. When the answer of the mail service is lost, the
outcome is recorded as unknown and nothing is sent again by itself. The mail service is
told to keep no copy in Sent Items.

While e-mail from the application is switched off, the administrator sees the link
once and hands it over. With e-mail switched on the application never shows a link to
staff, because whoever holds it could act as the client.

## Files

- Migration `202612240005_client_logins`: company and contact on `PortalUser`, table
  `ClientLoginLink`, a guard on places, four functions for the worker, and the rights
  of the two logins (`login-role-grants.ts`).
  It also rewrites the join of `guard_package_portal`, the earlier rule for a client's
  decision on a financial package: the new columns made its names ambiguous, and every such
  decision would have been refused.
- `commercial/client-login-records.ts`, `client-login-mail.ts`, `client-logins.ts`,
  `client-logins-controller.ts`; `platform/client-contact.ts`, `platform/portal-auth.ts`;
  the two activation paths in `governance`; `worker.ts`.
- New: `GET /api/ui/administration/client-logins/{clientId}` and `POST …/places`,
  `…/links` and `…/end`, for firm-wide administrators.
- Interface: `features/admin/client-logins.ts`; the sign-in page `apps/web/src/portal.ts`.

## Verification

Run on 2026-12-24.

| Check | Result |
| --- | --- |
| `client-logins-ui.integration` (new), through the complete application: two yearly engagements from the lead to activation, the link, the first password, a forgotten password, a second contact, an address used by another company, ending an engagement and a login, a changed address, an inactive contact | pass |
| The same activation request sent twice: one login, one place, one link | pass |
| Mail service without a token, cut off during the sending, and refusing | link waits; outcome unknown and not repeated; refusal shown |
| The administrator's page in Chromium on the built interface at 1440 and 390 px: show a link, open and end a login | pass, no failed request |
| Every table and function the code uses is granted to the login that runs it, and to no other | pass |
| Whole repository: type checks, lint, module boundaries, builds, contracts, 692 unit tests, 160 integration suites, interface tests, database upgrade rehearsal | pass |
| `period-intake-ui` on this machine | exceeds its limit of 180 s; passes in 191 s in a copy whose only change is a limit of 500 s. Every part takes about 2.5 times as long as in CI, where it passed in 94 s before this change |
| Found on the way: a client's decision on a financial package failed with an ambiguous column name. Rule rewritten in the same migration. The release suite of the next change (final documents in the portal) reaches it and passes | fixed |

## Limits and questions

- No e-mail was sent to a real mailbox. The tenant has no consent for `Mail.Send` and
  no sender yet; the test uses a simulated mail service.
- The second sign-in step followed on the same day: [password and code](client-second-step-2026-12-24.md).
- For the firm: a contact of two companies needs two e-mail addresses.
- Logins that existed before this change keep working. They name no contact, so an
  administrator can end them but not send a new link; opening the login for the contact
  with the same address connects the two.
- Rollback: the previous release runs on the changed tables. It opens no logins.
