# D05: an opinion when a Critical confirmation reply is missing (R23-D05, 2026-12-23)

Decision: `R23-D05`, adopted in
[the owner adoption record](../../decisions/R23-owner-adoption-2026-12-23.md).
Requirements: M3-06, M4-03 and AC-23. It replaces the earlier rule, in which a
missing Critical reply stopped every report.

## What changed

- **Critical by default.** The register now also takes bank and custodian
  confirmations. Every case for a bank or facility, investments held by a
  custodian, or a lawyer starts as Critical, including nil and closed bank
  accounts. The database sets this. Cases registered earlier keep the status
  they had.
- **No downgrade once approved for sending.** The Engagement Partner can lower a
  default before approval. Afterwards the service, the database and the screen
  all refuse. Raising a case to Critical is still allowed.
- **The Partner decides the effect on the opinion.** When every Critical request
  has a settled outcome and at least one has no usable reply, the Partner can
  clear the file only by choosing a qualified opinion or a disclaimer and giving
  a reason. The clearance stores the exact cases without a reply.
- **Only that opinion can follow.** An unmodified opinion, an adverse opinion or
  the other modified opinion is refused when the opinion is recorded, when the
  report is signed, when the final report is authorized, in the release check
  and at issue.
- **Quality review first.** The recorded effect counts as a modified opinion, so
  the quality review is mandatory (R23-D09). The report cannot be signed until
  the reviewer concurs.
- **A later reply reopens the decision.** If the cases without a reply change,
  or a new reply waits for review, the clearance no longer holds and the Partner
  must record it again.
- **Unchanged.** Other procedures cannot replace a Critical confirmation. A
  forwarded reply is not reliable evidence.

## Files

- Migration `202612230013_critical_confirmation_opinion`: two more confirmation
  areas, `NativeManualConfirmationCase.criticalByDefault`, the no-downgrade rule,
  and three `AuditPartnerClearance` columns with a check that a clearance either
  has no missing reply or names the cases, the effect and the reason. No new
  table, so no new database rights.
- `reporting/confirmation-opinion.ts` holds the rule in one place.
  `reporting/audit-completion.ts`, `audit-release.ts`,
  `audit-release-candidates.ts`, `eqr-applicability.ts` and
  `governance/lifecycle.ts` use it.
- `fieldwork/completion-confirmations-evidence.ts`,
  `native-manual-confirmations.ts`, `confirmation-response-review.ts` and
  `completion-snapshot.ts`.
- `apps/ui`: `completion.ts`, `confirmations.ts`, `confirmation-contracts.ts`.
- No route, capability or dependency was added. The clearance request accepts an
  optional `confirmationEffect`; existing requests work as before.

## Verification

Run on 2026-12-23 on top of `61551008`. The build, lint, unit, UI and contract
checks ran in clean copies of the tree; the integration suites used PostgreSQL
18.6 in Docker, with every request and worker job limited to the rights of the
deployed database logins.

| Check | Result |
| --- | --- |
| `verify:affected` (boundaries, type checks, unit tests) | Pass, 689 tests |
| `lint`, `build`, `contracts:check`, `verify-ci-workflow` | Pass |
| Type check of the test project | Pass |
| `test:ui`, all UI unit tests | Pass |
| `confirmation-opinion-ui` (new): the whole route from a missing bank reply to the issued qualified report, with and without a real browser | Pass |
| `audit-completion-gates-ui`, `audit-completion-releases-bundles-ui`, `audit-release-archive-ui`, `audit-deliverables-early-lock-amendments-ui` | Pass |
| `quality-partner-ui`, `service-independence-ui`, `confirmation-limit`, `fieldwork-procedures-intake-ui` | Pass |
| Four `acceptance-*` suites, `admin-m365-pbc-records-copies-ui`, `contracts`, `route-refusals` | Pass |
| `lifecycle`, `canonical-state-derivation`, `compliance-archive-deadline`, `database`, `login-table-rights` | Pass |
| `fee-payments-ui`, with its confirmation steps in a real browser | Pass on the second run, see below |
| `screen-render-ui`: 66 screens at desktop and phone width | Pass; `/app/overview` stays pending as before |
| `rehearse-upgrade`, `rehearse-worker-monitor` | Pass |

`fee-payments-ui` failed at first. Its fixture recorded alternative procedures
on a lawyer's confirmation, which is now Critical and refuses them. The fixture
now uses a receivable for that step. The refusal on a Critical case was already
tested in the same suite and still passes.

Screenshots reviewed: the case with a missing reply, the Partner's decision at
390 px and the recorded clearance at 1440 px.

## Interpretations for the firm to confirm

1. The register does not send requests, so it has no sending date. "Sent" is
   taken as "approved for sending", which is the earlier and stricter point.
2. The Partner records the intended effect first and the quality review follows.
   Nothing can be signed before the reviewer concurs.
3. A missing reply can lead to a qualified opinion or a disclaimer. It does not
   allow an adverse opinion, because a gap in evidence is not proof of a
   misstatement.
4. The opinion must match the recorded effect exactly. To change it, the Partner
   records the clearance again.
5. The adopted text limits custodian and lawyer cases to material ones. The
   system cannot judge that, so it marks all of them Critical and the Partner
   lowers the immaterial ones before approval.

## Limits and follow-up

- The register does not check that every bank account the client holds has a
  confirmation case. The team must still check completeness.
- If management refuses to let a request be sent, record it as an approved
  request with no response, and explain it in the rationale.
- If a reply arrives after the final report is authorized but before issue, the
  issue is blocked. The lifecycle has no step back to Partner approval, so the
  Partner cannot yet record a new clearance at that point. This limit existed
  before; the firm needs to say how it wants that case handled.
- No confirmation has been sent to or received from a real bank, custodian or
  lawyer. No qualified auditor has reviewed this. The record of adoption is not
  a professional sign-off.

## Deployment and recovery

Apply `202612230013_critical_confirmation_opinion` before starting the new
version. The earlier version can still run on the migrated database: the new
columns have safe defaults. It would not offer the new opinion route, and it
would refuse a clearance that has a missing reply.
