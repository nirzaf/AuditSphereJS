# D05 / M3-06: critical request approval is not a response

On base `6ecc210e`, the signed-in completion read changed to READY_TO_REQUEST after the internal approval of a critical confirmation even though no response had been reviewed. The local PostgreSQL fixture reproduced the incorrect read without attempting clearance on the earlier implementation. The original workflow [requires critical returns](../../sources/requirements-current.md#433-three-tier-review-matrix--workflow-governance). The approved [Revision 2.3 M3-06 and AC-23](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#M3-06) preserve the critical block, separate reliability review from receipt, and do not equate a holding letter with delivery. The interim [D05 decision boundary](../../parity/traceability/rev23.json) is unchanged.

The scoped completion and manager/holding-letter evidence now share the latest request action and the latest response review. An approved critical request stays outstanding if it has no response, an unreliable response, or a reviewed difference without reliable evidence. A reliable returned response or reliably reviewed difference uses the existing independent response-review rule. The completion projection cannot infer a dispatch date from the request's creation date. No rules for noncritical cases, roles, provider activity or stored historical records changed.

The PostgreSQL completion fixture checks the existing Partner command rejects both missing and unreliable responses without recording a new clearance; it accepts an independently reviewed reliable difference and keeps the existing noncritical alternative-procedure behavior. This does not attest to external delivery, evidence origin, an actual report issue or a new professional decision. M3-06 remains partial.

On the same base, using Bun 1.5.0 and disposable PostgreSQL 18.6, the build-first completion gates and adjacent release/bundle regression suites both passed (22.536s combined). verify:affected passed strict types, both production Angular builds and 596 unit tests. Lint, contract verification, fresh migrated TypedSQL and CI inventory also passed. No application update, configuration change or dispatch is required to reproduce these local tests.

## Response review timing

At `209786f` the original completion integration passed in 21.18 s. A
new disposable PostgreSQL case recorded a reliable review while a critical
request was still a draft. Approving that request changed Partner clearance
to READY_TO_REQUEST with zero unresolved critical cases. The regression
failed in 13.34 s.

The response service now refuses reliable returned and reviewed-difference
outcomes on a critical draft. The shared completion query also verifies
that the latest response review was recorded strictly after the scoped
APPROVE action. PostgreSQL compares both timestamps at stored precision.
The unique approval is separate from later criticality edits. No earlier
review can substitute for the latest one. A timestamp tie cannot establish
chronology. No historical rows, role grants or professional defaults changed.

On Bun 1.5.0 the completion integration passed in 15.97 s and the adjacent
release and bundle integration passed in 10.03 s. Both premature commands
were rejected without a review row. A synthetic retained review predating
approval left the case unresolved and Partner clearance returned 409 with
no new clearance. The existing later independent review and noncritical
alternative procedures still passed. Preserve retained responses and obtain
a current review where needed. Reverting the checks restores the early
clearance risk. External confirmation delivery and D05 acceptance remain open.

Lint, verify:affected (642 unit tests, type checking and both Angular builds),
traceability, workflow validation and RUN_RELEASE_BROWSER=1 verify:task T129
passed. The three release integrations covered candidate issue, upload freeze
and archive recovery. Chromium exercised release checkpoints and issue.
The chronology regression used the service and authenticated API.

## Confirmation audit attribution

At `1f4f5f3` on 2026-12-22, the completion integration passed in 21.79 s.
A regression supplied an authorized manager alongside the preparer for a
NO_RESPONSE entry. The response stored no reviewer but the audit event
credited the manager. The new assertion failed in 16.42 s.

The append-only event now derives its actor from the stored response.
NO_RESPONSE and RETURNED_UNRELIABLE credit the preparer. Independently
reviewed outcomes credit the recorded reviewer. Existing scope, access,
criticality and independent review checks still run. The change applies
only to new events. Preserve historical records for reconciliation by
review ID. Reverting the change would allow inconsistent attribution again.

After the fix the PostgreSQL completion regression passed in 14.62 s.
Lint, affected type checks and builds, 642 unit tests, contract checks and
all three T129 suites passed (12.28 s, 10.36 s and 45.47 s). Automated
Chromium covered release checkpoint and issue. The attribution assertions
used the service and database directly. D05 and live delivery remain open.

## Independent reviewer identity

At a7a61dc the disposable PostgreSQL completion test supplied one manager
UUID in lower and upper case. The service missed self-review and the
database refused the insert with SQLSTATE 23514 (13.67 s). No self-review
was saved. A second run against the same compiled baseline reached
PostgreSQL with an invalid reviewer UUID (22P02, 11.46 s).

The service now parses both actor identifiers with the existing case UUID
validator before membership, capability and independence checks. The
regression expects 400 for either malformed actor, 403 for equivalent
identities, and a stored independent reviewer and matching audit event for
distinct uppercase identifiers. Reverting restores database-level errors
for these invalid inputs. No changes to database constraints or roles.

Bun 1.5.0 lint and verify:affected passed with 642 unit tests and both
Angular builds. After rebuilding the server, the completion integration
passed in 13.25 s. T129 with RUN_RELEASE_BROWSER=1 passed all three suites
(11.90 s, 9.58 s, 38.10 s). The service test checked actor identity.
Automated Chromium exercised release. D05 and live delivery remain open.
