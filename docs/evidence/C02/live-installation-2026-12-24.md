# What a live installation needs

Date: 2026-12-24. Decision: [D33](../../decisions/D33-delegated-product-choices.md), D-P85, D-P86 and D-P87.

## Why

The suites insert their users, rights and some approvals directly into the database. A live installation cannot do that. One
audit was therefore walked through the real routes, starting with a new firm and its first administrator. This record holds the
first three gaps it found. The others are listed at the end.

## What changed

- **Roles.** Every new person had the lowest role, and nothing could change it. Nobody could become a Partner. Administrators now
  give each role with its rights in one reviewed step, and end all access of somebody who leaves in one step.
- **Portal terms.** The client portal needs accepted terms, which came from server settings that no guide mentioned. A Partner now
  approves them in the application.
- **Workflow parts** (tasks, templates, time tracker, reminders, PDF answers, delegation) were off without a word. They are on.

## Checks

The shared fixture `apps/api/tests/yearly-engagement-fixture.ts` now brings in its Partner, colleague and finance people through
the administrator's screens. Twelve suites use it, so they run with exactly the rights an installation can give.
`staff-roles-ui` and `portal-engagement-choice` cover the new parts, also in the browser.

With these rights the walk reaches Partner approval: enquiry, acceptance, proposal, letter, advance, activation, team, trial balance,
mapping, materiality, risks, plan, 164 procedures, manager review, memorandum, clearance and the quality decision.

## Still open

1. The representation letter and the signed copy from the client work only in tests. No report can be released without them.
2. A client's PDF for a request can be uploaded, but not accepted as evidence.
3. Nineteen rights that finishing an audit needs come from no team role.
4. The statement lines exist only in the earlier workspace. The client's chart and the statement layout are typed line by line.
5. The main workspace has no button for the steps to Partner approval and to the authorized report, and its lifecycle panel gives
   up once planning starts.

## Rollback

The migration only adds a table. The earlier release ignores it. Roles that administrators gave stay.
