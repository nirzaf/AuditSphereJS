# Commercial lifecycle projection (C07, partial)

Comparator: .NET `AuditSphere` at `bf9f44137377c850af4f750dc42fd75f71a67755`,
`EngagementLifecycleQuery.BuildReportAsync`, source blob
`36c53787c0650426083eab409d5a44c331cfab69`.

The authenticated staff workspace now reads the commercial stages from
`GET /api/ui/engagements/{id}/lifecycle` on the exact firm, client and engagement.
It uses a repeatable-read snapshot and checks current scope again before
responding. An engagement assignment plus a current scoped read grant is the
minimum. Detailed blockers and action links additionally require management
authority with a firm-wide read grant. The view never grants action authority.

* Discovery: select the one live opportunity for the client, service and period.
  An ambiguous or stale basis does not advance. Preserve the exact opportunity
  query parameter in the assessment action.
* Proposal: require the reviewed opportunity's current unconditional acceptance.
* Dual-key: distinguish a dispatched offer, a current client acceptance of the
  exact offer, and current independent Partner clearance. A status alone is not
  an acceptance receipt.
* Advance: show unresolved holds, exact letter issuance and client terms,
  fee linkage, and the allocated advance. A fully allocated advance is not
  an activation, permission or invitation.

The JS role model is not a one-to-one copy of source roles. It withholds
sensitive details from limited readers and never exposes the underlying
commercial records in this response. The initial release projected pre-activation records; the subsequent extension
covers only the provable start of stage 5, described below.
Further planning, stages 6–11, the original guided blocker details, and visual differential
verification are still open. This is a partial read route, not an activation
mutation. No migration is required for this projection.

### Validation

* Authenticated Nest/Fastify and PostgreSQL 18.6 integration
  (`engagement-creation-ui.integration.ts`, `fee-payments-ui.integration.ts`)
  passed against disposable databases with only database process startup
  adapted. They cover scope denial, redaction after losing detail access,
  the exact opportunity basis, ambiguity, an unrelated offer, a missing
  receipt, a one-cent shortfall, fully paid but inactive, and (in the initial version) the explicit
  unsupported response after activation. Stages 2 and 3 use synthetic
  persisted opportunity/offer projections, not an external dispatch.
* All 9 Angular lifecycle tests passed, including path/query navigation,
  redaction and clearing stale progress on unsupported responses or sign-out.
  Angular TestBed uses mocked HTTP, not a live browser.
* Lint, type checks, both Angular builds and the 409-test Bun suite passed.
  None of these checks demonstrate a deployment or parity beyond this scope.


### Start of planning (stage 5 only)

A planning label is insufficient. The workflow must retain a matching immutable
activation, transition, actor, decision, review basis, time, exact activated
intent, current client generation, current commercial clearance and unchanged
engagement version. A queued or parsing trial-balance upload still leaves both prerequisites
open. No published balance, non-transient import, period dataset or source
decision, planning receipt, materiality assessment or retained procedure may
exist. A failed import is unsupported rather than treated as acceptance.
Only then does the view report that trial-balance acceptance and formal Partner
planning approval remain outstanding. A read never activates a portal or
authorizes an action.

The authenticated fee/payments suite passed on disposable PostgreSQL 18.6,
including the exact planning link for a manager, redaction with restricted
access, refusal after recall or input drift, and refusal of an unrelated draft
with a planning label but no activation. All 10 focused Angular lifecycle tests
passed, along with lint and the affected build and unit suite. The next evidence
milestone is current accepted trial-balance and independent Partner-approved
materiality; neither may be inferred from a mutable status. This adds no route
or deployment.

The [native engagement tracker](native-engagement-progress-2026-12-16.md)
uses the same scoped lifecycle evidence, with a separate task-work authorization.

### Independently accepted trial balance during stage 5

The [reference lifecycle](https://github.com/nirzaf/AuditSphere/blob/f79de08aeea38d7f080c02f94804ecea6064563d/src/AuditSphereOps.Application/Acceptance/EngagementLifecycleQuery.cs#L397-L418) distinguishes the trial-balance blocker from Partner materiality approval. The target can now clear the trial-balance blocker for a genuinely activated engagement in stage 5 with [one exact external no-book trial-balance context](https://github.com/nirzaf/AuditSphere/blob/f79de08aeea38d7f080c02f94804ecea6064563d/src/AuditSphereOps.Application/Acceptance/EngagementLifecycleQuery.cs#L592-L664). It checks the scoped period dates, entity and currency, the selected independent acceptance receipt, the sealed source digest and exact worker validation result. Other context types and later work are not inferred. The result contains no dataset or acceptance receipt identifier; the existing scoped detail rules still apply.

In the [synthetic PostgreSQL 18.6 HTTP fixture](../../../apps/api/tests/fee-payments-ui.integration.ts), normal engagement activation preceded an ordinary CSV import and worker validation. Validation alone left the trial-balance blocker. A distinct authorized reviewer then accepted the exact source; only the trial-balance blocker cleared. The engagement stayed in stage 5, the accounting reporting period stayed `DRAFT` with its original revision, and Partner materiality approval was still required. The full finance fixture passed in 262.68 s using its existing hosted runner flags; no browser or live release is claimed. This is not accounting period activation or eligibility for schedule capture.
