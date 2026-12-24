# D08: staff open only the engagements they are assigned to (R23-D08, 2026-12-23)

Decision: `R23-D08`, adopted in
[the owner adoption record](../../decisions/R23-owner-adoption-2026-12-23.md):
"Staff can open only the client files they are assigned to, and this is in place
before any live client data goes in. They edit their own engagements only. Full
control of the document site is limited to administrators."
Requirements: SEC-01, SEC-02 and AC-44.

This record covers the staff rule and the document site. Closed files, client
sign-in, the quarterly access review and the operating targets are separate
parts of D08 and stay open.

## What changed

- **An assignment is always needed.** Workflow tasks, budgets, milestones, the
  deadline calendar, the time workspace and the communication register accepted a
  right for the whole firm or client as enough. They now also need a place on
  that engagement's team, in a role that allows the work. The rest of the
  engagement screens already did.
- **Lists show assigned engagements only.** A person with firm-wide rights and no
  assignment sees an empty work queue and an empty calendar, and is not offered
  as an assignee or a follow-up owner.
- **Client acceptance.** A right that names the client counts as an assignment to
  it. A firm-wide right opens the acceptance file only for people on one of that
  client's teams, within their role there. While nobody is assigned to the client
  yet, the firm-wide right is enough, because acceptance comes before the first
  team. The same rule applies to an engagement's onboarding readiness.
- **Group accounts.** A place in a group used to be enough to offer a member's
  approved package, or to submit an external pack for its engagement. Both now
  need a place on that engagement's team. Approving a component, calculating a
  run and opening a group report already did.
- **Leaving the team ends access.** A retained notification used to keep a
  person's place on the team after they were removed. The notification is now
  kept without it, and places that only a notification had kept are ended.
- **The document site.** The application gives staff no right on SharePoint. The
  "direct staff collaboration" setting can no longer be saved, verified or
  activated, and two screens that said assigned staff hold Full Control were
  corrected.
- **Upload routes.** Three v1 upload routes answered a request without a form
  with a server error. They now answer 400.

## Files

- Migration `202612230014_assignment_ends_access`: `Notification` refers to the
  person and the engagement instead of the assignment, a trigger still refuses a
  recipient who is not assigned when it is written, and the places that only a
  notification had kept are removed. No new table and no new database right.
- `practice/engagement-authority.ts` and `practice/native-work-authority.ts` hold
  the assignment rule; `workflow-tasks.ts`, `workflow-queue.ts`,
  `statutory-milestones.ts`, `communication-register.ts`, `resource-planning.ts`,
  `native-time-workspace.ts` and `native-time-change-query.ts` use it.
- `platform/ui-scope.ts` holds the acceptance and onboarding rule.
- `fieldwork/consolidation-workspace.ts`, `fieldwork/external-packs.ts` and
  `reporting/public.ts` limit what a group is offered.
- `practice/engagement-staffing.ts`, `reporting/eqr-applicability.ts` and
  `platform/notifications.ts` end access with the assignment.
- `microsoft365/selected-resources.ts`, `platform/single-file-upload.ts`.
- `apps/ui`: `admin/sharepoint.ts`, `admin/workspaces.ts`,
  `engagements/planning.html`.
- No route, capability or dependency was added.

## Verification

Run on 2026-12-23 and 2026-12-24 on top of `4f8f1fa3`. The build, lint, unit,
UI and contract checks ran in clean copies of the tree; the integration suites
used PostgreSQL 18.6 in Docker, with every request and worker job limited to the
rights of the deployed database logins.

| Check | Result |
| --- | --- |
| `verify:affected` (boundaries, build, type checks, unit tests) | pass, 691 tests |
| `lint`, `build`, `contracts:check`, `verify-ci-workflow` | pass |
| `test:ui` | pass |
| Upgrade of a database with old records, and the worker monitor (`rehearse-upgrade.ts`, `rehearse-worker-monitor.ts`) | pass |
| New suite `staff-assignment-boundary` and 52 suites touched by the change | 53 of 53 pass |
| All 155 suites, run before the group-accounts change | 138 passed; the other 17 stopped on local settings or old fixtures and pass now |
| Report and template suites, which need a browser sandbox | pass, run as an ordinary user |
| Month-end suite `period-intake-ui` | pass in 229 s with a longer time limit; this computer is slower than CI, where it needs about 110 of 180 s |
| Screen check of every page (`screen-render-ui`) | pass |

**Replay as an unassigned colleague.** A temporary test tool sent every staff
request and service call of 148 suites twice: first as a colleague with the same
role and the same firm-wide rights, but with a place on another engagement only,
then as the real person. Database triggers recorded and refused anything the
colleague tried to write. The replay used the code before the
group-accounts change, which has its own tests.

| | Suites | Calls repeated | Routes and services | Worked for the person, refused for the colleague |
| --- | --- | --- | --- | --- |
| First pass | 130 | 10,697 | 877 | 643 |
| Second pass, with local storage and queue settings | 14 of the other 18 | 3,127 | 548 | 441 |

Four suites cannot finish when every call is sent twice, because they count
calls or uploads, or need the normal request limits:
`m365-workspace-provisioning`, `upload-race`, `security-hardening` and
`m365-selected-resources`. All four pass in a normal run. No engagement file was
opened to the colleague.

The colleague could still use only these, each reviewed by hand:

- firm functions, listed under the first interpretation below;
- acceptance and onboarding of clients that have no team yet;
- creating an empty group for group accounts.

The tool is not part of the repository. Its lasting result is
`staff-assignment-boundary.integration.ts`, which checks the rule on the
services that this change corrected.

## Interpretations for the firm to confirm

1. Firm functions stay open to people who hold a right for the whole firm. They
   are leads, pipeline, proposals, quotations, engagement letters, fee
   agreements, invoices and payments, the firm's signatures and seal, the
   resource plan, workflow templates, practice analytics, the methodology
   library, the quality partner's pages, the administration pages and a person's
   own profile. They show client and engagement names, fees and dates, but not
   the audit file.
2. A right that names a client counts as an assignment to that client for its
   acceptance.
3. While nobody is assigned to a client, a firm-wide right is enough for its
   acceptance and onboarding.
4. A group has its own list of people. They define which clients belong to the
   group and see the packs, matches and journals recorded in it.

## Limits and follow-up

- **The document site.** The application cannot see rights that somebody gave
  directly in Microsoft 365. A tenant administrator must confirm that no staff
  account or group holds a direct right on the working or archive site.
- Seventeen routes answer "forbidden" for an existing engagement and "not found"
  for an unknown one. The difference shows only that an identifier exists, and
  identifiers cannot be guessed.
- No screen or command creates a client contact's login yet. This was found while
  preparing the client sign-in part of D08 and is recorded there as open.
- The rule was not tested in staging or with real accounts. That is an external
  gate.

## Deployment and recovery

Apply `202612230014_assignment_ends_access` before starting the new version. The
earlier version can still run on the migrated database, but it would again accept
firm-wide rights without an assignment. Before the update, check that everyone
who works on an engagement is on its team: people who relied on a firm-wide right
alone lose access. Administrators add them on the engagement's staffing page.
