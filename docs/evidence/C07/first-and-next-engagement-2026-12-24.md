# A client's first engagement, and the one of the next year (2026-12-24)

Requirements: M1-06 (onboarding outcomes) and scenario AC-06. Decision `R23-D08`:
staff open only the client files they are assigned to. Working notes: D-P5, D-P19
and D-P61 in [the parity record](../../parity/README.md).

A test that takes one client from the lead to an active engagement twice, for two
years, showed two dead ends that no earlier test had met. Earlier tests placed the
team and the portal record in the database themselves.

## What was wrong

1. **A new client could not get its first engagement.** Preparing a client needed
   a place on one of its teams. A client without engagements has no team, so
   nobody could open its page, add a contact or create an engagement.
2. **The second engagement of a client never opened for work.** The record that
   says whom to invite to the client portal existed once per client and stayed
   tied to the first engagement. Work on an engagement needs its own record.

## What changed

- **While nobody works for a client yet**, a partner whose commercial right covers
  the firm or names the client prepares it: its page, contacts, routing and
  engagements. The first team closes the client's file to everybody else.
- **A new page, "Engagement Partner".** The client page and the result of creating
  an engagement lead to it. It lists the firm's partners and says why some cannot
  be chosen: no verified certification, or work on a service that needs a separate
  team. Nobody can choose themself. The person who leads the engagement then adds
  the rest of the team.
- **Another partner may choose.** Someone who prepares the client cannot name
  themself, so any partner whose commercial right covers the firm or names the
  client may do it. This opens no file to them, and the audit trail records it.
- **Every accepted proposal has its own portal record.** Activating the engagement
  ties the record to it, also when the contact changed in the meantime. It invites
  nobody; an invitation has to check the contact itself.
- The migration adds the missing records of clients who already came back.

## Files

- Migration `202612240002_portal_intent_per_engagement`: three indexes in place of
  one, and the missing records. No new table, column or database right.
- `platform/ui-scope.ts` (`clientPreparationScope`, `canPrepareClient`,
  `approverNamingAuthority`), `platform/staff-access.ts`,
  `practice/engagement-staffing.ts`, `practice/portfolio-ui.ts`,
  `commercial/workspace-ui.ts`, `commercial/activation-evidence.ts`,
  `commercial/client-conversion-ui.ts`, and the commercial commands that ask who
  may prepare a client.
- One new route, `GET /api/ui/engagements/{id}/partner`. The choice itself uses the
  existing staffing route. The client page answer gained `withoutApprover`.
- `apps/ui`: `features/engagements/engagement-partner.ts`, the client page, the
  creation result and the context bar.

## Verification

Run on 2026-12-24 on top of `dfa83189`.

| Check | Result |
| --- | --- |
| `returning-client.integration` (new): the complete API with every guard, from the lead to activation for 2026 and 2027, with the refusals for people outside the team | pass |
| Upgrade of a database that holds returning clients (`rehearse-upgrade.ts`) | pass |
| Every screen in Chromium, including the client page, and the partner choice at desktop and phone width | pass |
| `verify:affected`: import rules, type checks, 691 unit tests in 139 files | pass |
| `lint`, `build`, `contracts:check`, `verify-ci-workflow` | pass |
| All interface tests: 2,709 in 265 files | pass |
| 159 of the 166 server suites, with the rights of the deployed logins | pass |
| Upgrade and worker monitor rehearsals | pass |

Four existing suites expected the old rule and were corrected. In
`client-relationships-ui`, `engagement-letter-terms-ui` and `proposal-dispatch-ui` a
client without any team had been closed to firm-wide commercial staff; the refusal is
now tested with a client that has a team. `staff-assignment-boundary` now expects the
page for choosing the partner to open while an engagement has no approver.

Seven suites did not run here, because this machine lacks the services or the browser
setup they need: `clamav`, `document-templates`, `document-version`, `foundation`,
`local-services`, `pdf-renderer` and `period-intake-ui`. CI runs all of them.

## Limits and questions

- A firm with **one** partner still cannot staff an engagement, because nobody may
  choose themself. The source application lets an administrator do it. Whether this
  one should is a question for the firm.
- Starting next year's evaluation of a client still blocks this year's engagement
  while it is open. That is the next change.
- Staff cannot create a client contact's login yet, and the client portal serves a
  contact with one open engagement only. AC-06 stays partial for these two and for
  the live Microsoft 365 and e-mail checks.
- Rollback: the previous release still works on the changed table for clients with
  one accepted proposal. Do not restore the old index once a client has two records.
