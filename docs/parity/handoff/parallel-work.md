# Parallel parity work: optional second contributor

Coordination note, 17 December 2026. The solo-developer assumption in the historical [continuation brief](CONTINUE.md) describes that handoff. A second contributor (Claude Duet) may now join. This note does not claim that anyone has joined, grant write access, or authorize a release.

## Divide the work by file ownership

| Contributor | First area | Avoid |
| --- | --- | --- |
| Integration maintainer | Published client journals, scoped review points, client requests, sampling, reporting and cross-role browser journeys. Owns the API, database, shared routes, persistence, authorization, integration fixtures and parity register. | The second contributor’s checklist and focused tests while claimed. |
| Duet, if available | Acceptance checklist on desktop and mobile. Start with [the component](../../../apps/ui/src/app/features/acceptance/checklist.html), its sibling `checklist.scss` and `checklist.spec.ts`. Add tests and fix demonstrated presentation or accessibility gaps in those files. | API contracts, migrations, Prisma, shared styles, routes, CI, register and integration fixtures. Flag any required cross-cutting change for the maintainer. |

For an independent check, use synthetic records at a narrow phone width and at desktop width. Compare required, optional and unneeded evidence. Show that a saved answer survives deferral and a later attachment. Required evidence must stay visibly outstanding until attached, including in the summary. Verify keyboard navigation, focus and text wrapping. Never turn a visual fix into a change in clearance or file-validation policy. Distinguish component tests from a real browser comparison against the original application.

## Suggested Duet tasks, in order

Pick one unclaimed task at a time. These are recommendations, not assertions that the behavior is broken. The paths below are relative to [the Angular feature directory](../../../apps/ui/src/app/features/).

1. **Acceptance evidence, `acceptance/checklist.{html,scss,spec.ts}`.** Prove deferral, later attachment and clearance messaging as described above. Include the three evidence requirements and check labels at 390 px and 1440 px.
2. **Global search, `search/search.spec.ts` and local presentation in `search/search.ts`.** Check that the slash shortcut focuses the search box from the page but not from an input or an open dialog. Type two searches with responses returned out of order. A late response must not replace a newer result or reveal a prior selection after the user changes scope. Keep the search contract and permission checks intact.
3. **Client hierarchy, `clients/client-relationships.{html,scss,spec.ts}`.** Check a long organization name, paging and a failed next-page read at both widths. Preserve the last authorized page on a transient error, announce the error, then show each row once after retry. Clear old rows on an authorization failure or a client change. Do not change profile writes, hierarchy rules or permission handling.

A failing test that needs work outside its boundary is useful evidence. Record the reproduction and dependency; do not weaken the assertion or quietly expand the claim.

## Coordinate on the current branch

1. Read the latest `origin/main` log and inspect outstanding edits in your own checkout. Before editing, record a claim in a separate dated note in this directory with contributor, base commit, exact files and planned checks. If a claim overlaps, agree on a handoff before either contributor edits those files.
2. Use separate checkouts and disposable test databases. Only one writer allocates migrations, updates the schema or changes a persistence contract. Leave a dependency note rather than choosing a competing migration number or modifying an applied migration.
3. Record verified checks, remaining gaps and released files in the claim. Use synthetic evidence only. No customer data, recordings, credentials, production endpoints or proprietary source material.
4. With the applicable authorization, stage only owned changes and use ordinary rebase and push to `main`. Inspect incoming commits, preserve both contributions, and rerun affected tests after rebasing. Stop on incompatible changes or a rejected push; never force. No deployment or provider activity.

A route match is not replacement proof. Report tested behavior separately from route coverage and keep unverified claims explicit.
