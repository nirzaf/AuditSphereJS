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
commercial records in this response. The initial projection rejects unsupported
legacy, activated and post-commercial scopes with a distinct unavailable state.
Stages 5–11, the original guided blocker details, and visual differential
verification are still open. This is a partial read route, not an activation
mutation. No migration is required for this projection.

### Validation

* Authenticated Nest/Fastify and PostgreSQL 18.6 integration
  (`engagement-creation-ui.integration.ts`, `fee-payments-ui.integration.ts`)
  passed against disposable databases with only database process startup
  adapted. They cover scope denial, redaction after losing detail access,
  the exact opportunity basis, ambiguity, an unrelated offer, a missing
  receipt, a one-cent shortfall, fully paid but inactive, and the explicit
  unsupported response after activation. Stages 2 and 3 use synthetic
  persisted opportunity/offer projections, not an external dispatch.
* All 9 Angular lifecycle tests passed, including path/query navigation,
  redaction and clearing stale progress on unsupported responses or sign-out.
  Angular TestBed uses mocked HTTP, not a live browser.
* Lint, type checks, both Angular builds and the 409-test Bun suite passed.
  None of these checks demonstrate a deployment or parity beyond this scope.
