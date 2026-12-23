# C06: four services, and independence for audit clients (R23-D03, 2026-12-23)

Decision: `R23-D03`, adopted in
[the owner adoption record](../../decisions/R23-owner-adoption-2026-12-23.md).
Requirements: D03, AC-52, M1-04, M2-01 and M2-07. D03 stays Partial; see
[Limits](#limits-and-follow-up).

## What was found

- Three of the four launch services existed. Accounts preparation (ISRS 4410)
  was missing.
- Nothing stopped the firm from activating an internal audit, or accounts
  preparation, for a client whose financial statements it audits.
- No engagement recorded which edition of the standards it follows.

## What changed

- **Accounts preparation** can now be chosen for an opportunity, contracted and
  opened, like the other services. The audit plan, opinion, signature and
  release refuse it, as they already refused the other two. Review
  engagements, open-ended bookkeeping and any other service are still refused.
- **Internal audit for an audit client is refused**, with no exception.
- **Accounts preparation for an audit client** is allowed only when all of these
  hold:
  1. The quality partner has recorded that the client is not a public-interest
     entity.
  2. The audit's Engagement Partner has approved independence and confirmed that
     the work is routine bookkeeping. A later change of the marker ends the
     approval.
  3. No person works on both teams.
- **Where it is checked.** Activating either engagement, signing the audit
  report and authorizing the report (`SERVICE_INDEPENDENCE_UNRESOLVED`). A draft
  does not block the other engagement; it is checked when it is activated.
- **Separate teams.** Both staffing paths refuse a person who works on the other
  engagement once that work has started. So does the appointment of a quality
  reviewer. A person who prepared the accounts and then left the team still
  counts for the same period.
- **Edition of the standards.** The database sets it from the service and the
  period, so no caller can choose another. Audits of periods beginning on or
  after 15 December 2026 follow the ISAs with the revised fraud and
  going-concern standards. The engagement page shows it.
- **Screen.** The audit's engagement page lists the client's restricted services
  with their open issues. The Engagement Partner records the decision there.

## Files

- Migration `202612230012_service_separation`: append-only
  `ServiceIndependenceApproval`, `Engagement.standardsEdition` with its
  trigger, and the API login's rights on the new table.
- `platform/team-separation.ts` (shared rule),
  `governance/service-independence.ts`,
  `governance/service-independence-ui-controller.ts`,
  `governance/engagement-activation.ts`, `governance/lifecycle.ts`,
  `reporting/audit-release.ts`, `reporting/eqr-applicability.ts`,
  `practice/engagement-staffing.ts`, `platform/staff-access.ts`,
  `commercial/service-routes.ts`, `commercial/workspace-ui.ts`.
- `apps/ui`: `service-independence.ts`, `engagement.ts`,
  `engagement-contracts.ts`.
- Routes added: `GET` and `POST /api/ui/engagements/:id/service-independence`.
- Contract: gate code `SERVICE_INDEPENDENCE_UNRESOLVED`. The engagement read
  adds `standardsEdition` and `servicesToAuditClient`. No dependency changes.

## Verification

Run on 2026-12-23 against PostgreSQL 18.6 in Testcontainers with synthetic
records, Bun 1.5.0 and the pinned Chromium. Requests ran with the rights of the
deployed API login.

| Check | Result |
| :--- | :--- |
| `service-independence-ui` (new, CI shard 4) | Pass. Covers activation of all four services, refusals for other staff and an unmarked client, approval, withdrawal, retry, stale versions, the changed marker, shared and former team members, the quality reviewer, period overlap, a declined engagement, a closed audit and the edition for each service, on both sides of 15 December 2026 |
| `audit-release-archive-ui` | Pass. An active internal audit stops signing and report authorization |
| `engagement-staffing-ui` | Pass. Staffing refuses a person who prepares the accounts |
| `acceptance-unsupported-route-ui`, `opportunities-ui` | Pass with the fourth service. Audit pages and commands refuse it |
| `lifecycle` | Failed first: its fixture has an active internal audit beside the audit, so the new gate correctly appeared. The suite now checks that refusal, resolves it and keeps its earlier assertion. Pass |
| `workspace-ui` and 25 more suites that use activation, staffing, signing, quality review or release | Pass |
| `screen-render-ui` | Pass. In the browser the panel shows the refusal for a public-interest client, does not offer approval and records the decision. Also checked at 390 px |
| `route-inventory`, `route-refusals`, `login-table-rights` | Pass. Two routes added; both refuse anonymous, forged, client, expired, revoked and CSRF-less calls |
| `bun --bun run test:ui` | 2,701 pass in 264 files |
| `bun --bun run verify:affected` | 689 pass in 138 files, with boundaries and type checks |
| `lint`, `contracts:check`, `verify-ci-workflow`, tests and tools type checks, `build` | Pass |
| `scripts/parity/rehearse-upgrade.ts` | Pass, 108 to 345 migrations with replay and restore. It covers the new grant to the API login |
| `scripts/parity/rehearse-worker-monitor.ts` | Pass |

## Interpretations for the firm to confirm

The adopted text does not settle these. The software takes the stricter reading
except where noted.

1. "No internal audit" is written for listed and public-interest clients, and
   other audit clients may have only routine bookkeeping. Together that refuses
   internal audit for every audit client.
2. "Separate team" includes partners. The same partner cannot lead the audit and
   the accounts preparation.
3. Agreed-upon procedures are not restricted for audit clients.
4. A finished service for a period that does not overlap the audit's is not
   flagged. Two services in progress at the same time always are.
5. The firm accepts the Engagement Partner's written statement that the work is
   routine. The system does not inspect the bookkeeping itself.

## Limits and follow-up

- **Report templates are not in place.** Agreed-upon procedures, internal audit
  and accounts preparation have no generated report. The firm must approve the
  wording first. D03 stays Partial until then.
- Engagements already active for the same client are not changed. If one
  conflicts, the audit report cannot be signed until it is resolved.
- The first accounts preparation for each audit client needs the public-interest
  marker, so the firm must first name its quality partner.
- No qualified auditor or live tenant has reviewed this. The record of adoption
  is not a professional sign-off.

## Deployment and recovery

Apply `202612230012_service_separation` and run `bun --bun run db:roles`. The
migration adds a table and one nullable column, and fills that column for
existing engagements. To return to the previous version, redeploy it; the table,
column and trigger can stay.

## Correction: the panel was too wide for a phone

CI run 51413756566 for `aa10dd6e` failed one check, `screen-render-ui`: the
engagement page was wider than a 390 px phone. A dropdown is as wide as its
longest option, and the grid around the two new dropdowns could not shrink
below that.

The local run had passed for two reasons. The fonts here are narrower than the
ones in CI, and the test compared the page with the full 390 px, although the
scrollbar leaves 375 px. The page was already 385 px wide here.

- The panel's columns can now shrink to the space available.
- The width check now uses the space left beside the scrollbar, so it catches
  this defect with either set of fonts. When a page is too wide, it names the
  elements that cause it and ignores those inside a scrolling area.

Measured at a 390 px window, before and after the change:

| Extra letter spacing | Page width before | Page width after |
| --- | --- | --- |
| None | 385 px | 375 px |
| 0.2 px | 393 px | 375 px |
| 0.4 px | 401 px | 375 px |
| 0.7 px | 412 px | 375 px |
| 1 px | 424 px | 375 px |

The extra spacing stands in for wider fonts. After the change all 66 checked
screens pass the stricter check. The portfolio overview is still reported as
pending because of its known source gate.
