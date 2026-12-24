# Second sign-in step of client contacts (2026-12-24)

Requirement: decision D08, "Each contact has a named login with multi-factor, for their
own company only." Scenario AC-06, control SEC-01. Register: D-P71 in
[the parity record](../../parity/README.md). It follows
[the logins themselves](client-logins-2026-12-24.md).

## What changed

- **Password and code together.** A client contact signs in with their e-mail address,
  password and the six digits that an app on their phone shows. The answer is the same
  whichever of them is wrong.
- **Setting it up.** The one-time link leads to a page with a QR code, the key as text
  and a link for people who read the page on that same phone. The contact chooses a
  password and enters the first code. The login works only after that.
- **The link alone is no longer enough.** After a forgotten password the contact gets a
  new link and confirms the new password with the app they already have. Someone who
  reads the e-mail cannot get in without the phone.
- **Lost or new phone.** An administrator ends the app on the page Users & Access, with a
  reminder to make sure first that the request comes from the contact. The contact is
  signed out everywhere, links that were on their way stop working, and the next link
  starts a new app.
- **Guessing.** Each code works once. Five wrong codes in a row with the right password
  pause sign-in for 15 minutes, from any address, and the administrator sees it. After 50
  only a link for a new phone helps. Wrong passwords do not count, so nobody can lock a
  contact out without knowing the password.
- If a phone drops the page while its owner looks at the app, the page goes on where it was.

Any app for time-based codes works (RFC 6238), such as Microsoft Authenticator or Google
Authenticator. Nothing is sent by text message.

## Where the key is

The key of each app is derived from a secret of the API, `PORTAL_SECOND_STEP_KEY`, and the
id of the app's row (HKDF-SHA256). The database holds no key, so a copy of the database
makes no codes. The page shows the key once, to the sign-in with the link that started it.
Production does not start without the secret. The worker does not need it and must not
hold it.

If the secret is lost or changed, every client contact needs a link for a new phone.

## Files

- Migration `202612240006_portal_second_step`: table `PortalAuthenticator` with a guard,
  and the rights of the API login. The migration signs every contact out. Nobody has an
  app yet, so each contact needs a new link from an administrator.
- `platform/portal-second-step.ts` (codes, app keys, limits), `platform/portal-auth.ts`,
  `platform/portal-auth-controller.ts`, `platform/config.ts`;
  `commercial/client-login-records.ts` and `client-logins.ts` (lost phone).
- New: `POST /api/v1/portal/auth/second-step`. Changed: `login` and `first-password` need
  `code`; `POST /api/ui/administration/client-logins/{clientId}/links` needs `newPhone`.
- `apps/web/src/portal.ts` and `qr-code.ts`; `features/admin/client-logins.ts`.

## Verification

Run on 2026-12-24.

| Check | Result |
| --- | --- |
| `client-sign-in-ui.integration` (new), through the complete application: an abandoned set-up, a code used twice, two sign-ins with one code at the same moment, wrong codes and the pause, another or no key on the server, a forgotten password | pass |
| The client's page in Chromium at 1440 and 390 px: link, QR code, reload, wrong and right code, sign-out, sign-in, the engagement | pass, no failed request |
| `client-logins-ui.integration`: a lost phone ends the password, the sign-ins and a link that is on its way; an ended login starts with a new app | pass |
| Codes in the tests come from a second implementation of RFC 6238 | equal |
| The QR code against two outside programs: the same squares as qrcodegen 1.8.0 for 259 texts of 1 to 858 bytes, all read back correctly by ZXing | pass |

## Limits and questions

- Not tried with a real phone. The QR code was read by software only.
- The first link proves only that the person reads the contact's e-mail. The firm may want
  to announce the link by telephone.
- After this version is installed, every client contact needs a new link. While e-mail
  from the application is off, an administrator hands each one over.
- Rollback: the previous release asks for no code. Contacts who chose their password after
  this change can sign in to it with that password.
