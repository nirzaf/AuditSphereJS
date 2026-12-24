# A client with two open engagements chooses between them (2026-12-24)

Requirements: M1-06 (onboarding outcomes), scenario AC-06, and the client role in
section 1. Decision D08: each contact has one named login, for their own company.
Register: D-P69 in [the parity record](../../parity/README.md).

This year's audit is usually still open when the next one starts. Since
[a returning client gets its next engagement](../C07/first-and-next-engagement-2026-12-24.md),
the same contact has a place on both.

## What was wrong

1. **The portal refused the client.** It worked only for a person with exactly one
   open engagement. When the second one opened, all of the portal closed, and staff
   could no longer share anything with that person.
2. **The portal terms were accepted once for each person and firm.** Neither a second
   engagement nor a new text of the terms could ever be accepted.
3. **The request list failed when uploads were on.** With uploads of documents
   switched on, the client's start page showed "Unsupported response" instead of the
   requests. The page expected that no request takes a document. This was so since
   2026-12-22 and was found by the new browser test.

## What changed

- The portal shows one engagement at a time. A bar above every page names it and, for
  a contact with several, offers the others.
- The choice belongs to the sign-in: it applies to every tab of that browser, and a
  second device keeps its own. A new sign-in starts with the engagement opened last.
- The terms are accepted for each engagement, and again when the firm changes the text.
- Staff share requests, letters and journals with a contact on an engagement whichever
  engagement that contact has open. An upload that has started goes to its own request,
  also after a change to the other engagement.
- When a contact's place on the engagement they have open ends, the portal shows
  another open one.
- The start page lists requests while uploads are on.

Unchanged: a person known to two firms is refused, and so is an engagement the person
has no open place on.

## Files

- Migration `202612240004_portal_engagement_choice`: one column on `PortalSession`, the
  unique rule for terms, and two functions. No new table or database right.
- `platform/portal-auth.ts`, `commercial/native-portal-first-sign-in.ts`,
  `reporting/portal-client-workspace.ts`; the portal pages of `practice`, `fieldwork`
  and `reporting` now share one check of the accepted terms instead of five copies.
- `GET /api/ui/portal/session` also names the engagements.
  New: `POST /api/ui/portal/session/engagement`. `POST /api/ui/portal/first-sign-in`
  accepts the engagement that was shown and refuses when another one is open by then.
- Interface: `core/portal-engagement-switch.ts`, `core/session.ts`,
  `features/portal/native-portal-account.ts`, `features/portal/native-portal-workspace.ts`,
  `features/engagements/portal-text-pbc-contracts.ts`.

## Verification

Run on 2026-12-24.

| Check | Result |
| --- | --- |
| `portal-engagement-choice.integration` (new): one contact and two audits through the complete application, from the invitation to uploads and a new text of the terms, on two devices | pass |
| The same journey in Chromium on the built interface: open a request, send a PDF, switch, read the other list, accept the new terms; at 1440 and 390 px | pass, no failed request |
| A read that overlaps with the change is answered for the engagement open now; a second change during the same read is refused | pass |

## Limits and questions

- Requests shared under an earlier text of the terms stay with that acceptance. After a
  new text is accepted, staff share them again.
- Staff cannot create a client contact's login in the application yet; the test creates
  it in the database. That is the next step. Added later on the same day:
  [logins of client contacts](../T073/client-logins-2026-12-24.md).
- The portal does not list the released final bundle yet.
- Rollback: the previous release runs on the changed tables. It refuses contacts with
  two open engagements again.
