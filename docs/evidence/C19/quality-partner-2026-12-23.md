# C19: quality partner decides on quality reviews (R23-D09, 2026-12-23)

Decision: `R23-D09`, adopted in
[the owner adoption record](../../decisions/R23-owner-adoption-2026-12-23.md).
Requirements: M2-03 and AC-10. It replaces the earlier rule, in which the
assigned Engagement Partner decided and named the reviewer.

## What changed

- **Who decides.** A firm-wide `EQR_DECIDE` grant marks the quality partner.
  The person must also be of partner grade. Anyone who has been Engagement
  Partner on the engagement is refused, even with the grant. The administrator
  assigns it on the access screen as the Microsoft role `QualityPartner`.
  Engagement staffing cannot give either quality capability.
- **Public-interest marker.** The quality partner first records whether the
  client is a listed company, bank, insurer or other public-interest entity.
  The marker is versioned and append-only. No decision is accepted without one.
- **Nine firm criteria.** Any one that applies makes the review mandatory.
  The system detects four from the file and will not let them be left out: the
  public-interest marker, a modified opinion, a recorded material uncertainty
  about going concern, and an approved prior-year restatement.
- **Reviewer.** Must be a partner or an external registered auditor, outside the
  engagement team, and not this client's Engagement Partner in the last two
  years. The appointment opens that one engagement to the reviewer.
  Replacement or withdrawal closes it again.
- **Signing.** Signing needs a decision by the quality partner. A "not required"
  decision overtaken by a later criterion stops signing until the quality
  partner decides again (`EQR_REVIEW_MANDATORY`). Decisions made by an
  Engagement Partner under the earlier rule stay in the history but no longer
  satisfy the gate. The report date cannot precede the reviewer's concurrence
  (R23-D02).
- **Screens.** New page **Quality reviews** for the quality partner lists open
  audits, records the marker and holds the decision form. The completion
  screen shows the same history to the team.

## Files

- Migration `202612230010_quality_partner`: `ClientPublicInterestClassification`,
  criteria and reviewer basis on `AuditEqrApplicability`, and scope checks on
  `RoleGrant`. New rows must meet the checks. Existing rows are kept.
- `governance/public-interest.ts`, `governance/partner-authority.ts`,
  `reporting/eqr-applicability.ts`, `reporting/audit-completion.ts`,
  `reporting/quality-reviews-ui-controller.ts`,
  `governance/public-interest-ui-controller.ts`, `practice/portfolio-ui.ts`,
  `fieldwork/completion-going-concern-evidence.ts`,
  `microsoft365/access-assignment.ts`.
- `apps/ui`: `quality-reviews.ts`, `public-interest.ts`, `eqr-applicability.ts`.
- Routes added: `GET /api/ui/quality-reviews` and
  `POST /api/ui/quality-reviews/clients/:id/public-interest`.
- Contract: capabilities `EQR_DECIDE` and `EQR_REVIEW`; gate code
  `EQR_REVIEW_MANDATORY`. No dependency changes.
- `db:roles` now also gives the API login its rights on the staffing tables.
  Before this, staffing changes failed under the deployed login. The older
  suites connect as the database owner and could not show it.

## Verification

Run on 2026-12-23 against PostgreSQL 18.6 in Testcontainers with synthetic
records, Bun 1.5.0 and the pinned Chromium.

| Check | Result |
| :--- | :--- |
| `quality-partner-ui` (new, CI shard 2) | Pass. Covers the marker, the four detected criteria, refusals for the Engagement Partner, the reviewer, a team member and a partner inside the two-year wait, appointment, replacement and withdrawal, retries, stale versions, and the signing gate. Part of it runs under the `auditsphere_api` login. |
| `audit-completion-gates-ui`, `audit-release-archive-ui`, `audit-deliverables-early-lock-amendments-ui`, `audit-completion-releases-bundles-ui`, `acceptance-unsupported-route-ui`, `compliance-archive-deadline`, `canonical-state-derivation`, `lifecycle` | Pass with a separate quality partner deciding |
| `acceptance-reporting-profiles-freeze-ui` | Its modified opinion had been signed with "no review needed". That is now refused; the suite checks the refusal and completes a review by an external registered auditor. Pass |
| `engagement-staffing-ui`, `staff-access`, `access-invitations-ui`, `staff-ui-session`, `admin-m365-pbc-records-copies-ui`, `workflow-tasks-ui`, `portfolio-ui` | Pass |
| `route-inventory`, `route-refusals` | Pass. Two routes added; both refuse anonymous, forged, client, expired, revoked and CSRF-less calls |
| `screen-render-ui` | Pass. A quality partner opens the page from the menu, records a marker and sees the matching criterion fixed. Also checked at 390 px |
| `bun --bun run test:ui` | 2,695 pass in 263 files |
| `rehearse-upgrade`, `rehearse-worker-monitor` | Pass |
| `build:server`, `lint`, `contracts:check`, `verify-ci-workflow` | Pass |
| `verify:affected` | Pass, 689 unit tests in 138 files |

The first `lint` and `verify:affected` runs failed on the import boundary rule:
`governance/public-interest.ts` imported the database client directly. The
marker is now recorded by `PublicInterestService`, which takes the database by
injection, and its route sits in a governance controller at the same path. The
baseline of allowed direct imports was not extended. The affected suites were
run again after this change.

The browser check found that the quality partner's menu was empty, because the
server listed no destination for a person outside every engagement. The
workspace availability read now lists **Quality reviews** while the grant is
live. It also found identical button names for two audits with the same title;
the names now include the client.

## Limits and follow-up

- Five criteria are the quality partner's own statement, not detected: required
  by law, difference of opinion, high-risk first year, overseas components and
  the 15% fee share.
- "External registered auditor" means the person has a staff login but no firm
  grade and no engagement assignment. The system does not check a register of
  auditors.
- An external reviewer needs a staff account before they can be appointed.
- The firm must name its quality partner. An administrator then assigns the
  role. Until then no new audit report can be signed.
- Reports signed before this change are not affected. An open audit with a
  decision by its Engagement Partner needs a new one from the quality partner.
- No qualified auditor or live tenant has reviewed this. The record of adoption
  is not a professional sign-off.

## Deployment and recovery

Apply `202612230010_quality_partner`, run `bun --bun run db:roles`, then assign
the `QualityPartner` role. The migration adds a table, nullable columns and
checks; it changes no existing row. To return to the previous version, redeploy
it before anyone records a marker or decision under the new rule. Its capability
check does not know the two new names, so revoke those grants first.
