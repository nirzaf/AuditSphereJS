# Evaluating a client for next year leaves this year's audit open (2026-12-24)

Requirements: M1-06 (onboarding outcomes) and scenarios AC-06 and AC-07. Working
note: D-P9 in [the parity record](../../parity/README.md).

The [two-year test](../C07/first-and-next-engagement-2026-12-24.md) showed the
fault: an audit is usually still open when the firm evaluates the client for the
next one.

## What was wrong

1. **Starting the evaluation stopped the open audit.** One number per client
   counted both changed facts and evaluations. A new evaluation therefore made the
   Partner's decision, and the audit work recorded on it, look outdated.
2. **Accepting the client for a later year stopped an open follow-up year.** An
   audit of a second or later year needs a decision of its own. A newer acceptance
   for another year withdrew it.
3. **A changed fact could not be repaired.** After a change of ownership, for
   example, a new acceptance did not reopen the pages of the audit, because they
   compared the client with the day of activation.

The source application behaves the same way in the first two cases.

## What changed

- Changed facts and evaluations are counted separately. A changed fact still asks
  for a new evaluation, whoever records it; the database sees to that.
- Until the Partner decides, a started evaluation changes nothing for open work.
- Accepting the client for a later year leaves every open year alone.
- **A decision against the client still stops all open engagements of that service.**
  The review step now says so before the Partner confirms. If the Partner accepts the
  client after all, the first year reopens; each later year needs its own acceptance
  again.
- Open years stop for a changed fact too, and open again once the Partner accepts
  them on the new facts.

## Files

- Migration `202612240003_client_evaluation_round`: a column on `Client` and one on
  `ClientAcceptanceDecision`, filled from the old number, and a trigger on each.
  No new table or database right. The other database functions are unchanged.
- `commercial/client-acceptance-ui.ts`, `commercial/client-assessment-ui.ts`,
  `commercial/engagement-risk-evidence.ts`, `commercial/engagement-lifecycle-ui.ts`.
- No route, field or status changed. Two sentences in the review step did.

## Verification

Run on 2026-12-24.

| Check | Result |
| --- | --- |
| `returning-client.integration`, extended: two open years while the client is evaluated, accepted, declined and accepted again for a third, then a changed fact, each followed by new acceptances | pass; each of the three faults above failed it on the code before its fix |
| `client-acceptance-ui`, `client-assessment-ui`, `acceptance-commercial-planning-ui` (AC-07) | pass |
| Upgrade of a database that holds clients with several evaluations (`rehearse-upgrade.ts`) | pass: 108 to 350 migrations; the evaluation numbers of clients with one to three evaluations are carried over, and a later change of facts raises both numbers |
| The new step against the earlier rule (a decision against the client is ignored for an open follow-up year) | fails as it should: the later year stays open instead of stopping |
| `verify:affected`, `lint`, `build`, `contracts:check`, `verify-ci-workflow` | pass |
| All interface tests (`test:ui`) | 2,709 pass in 265 files |
| Integration suites | 158 pass. The other eight need the CI runner: `clamav`, `document-templates`, `document-version`, `foundation`, `local-services`, `pdf-renderer`, `period-intake-ui`, `screen-render-ui` |
| Rehearsals of the upgrade, restore and worker monitor | pass |

## Limits and questions

- A new or changed **contact** counts as a changed fact, as in the source, so it
  stops the client's open audits until the Partner accepts them again. Whether the
  firm wants that is a question for the firm.
- A client's own books keep their stricter rule: a newer bookkeeping decision for a
  single opportunity closes them until the client is accepted as a whole.
- Rollback: the previous release runs on the changed tables, but does not see
  answers given in an evaluation that was started after the update. Decide open
  evaluations first, or start them again.
