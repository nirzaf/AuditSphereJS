# Technical Library: two publications, four independent staff sessions

The opt-in Chromium rehearsal exercises the real Angular library against the Nest controller and disposable PostgreSQL. The ordinary HTTP and database integration assertions still run first, including retained version, audience, and publication checks. No production keys, external providers, screenshots from customers, or licensed audit guidance are used.

With the workspace dependencies installed, the pinned Node tooling available, Docker running, and the host Chromium dependencies installed, run:

```sh
bun --bun run build:server
bun --bun run ng build ui
bun --bun run playwright install --only-shell chromium
RUN_TECH_LIBRARY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/technical-library-ui.integration.ts
```

The author prepares synthetic guidance and is refused when publishing their own draft. A second Partner publishes revisions 1 and 2. A staff reader sees the search hit rotate to revision 2, then reopens revision 1 after a reload and receives its original content and SHA-256. Staff outside the audience and a second firm cannot retrieve the restricted entry or another firm's historical guidance. The mobile and desktop captures show the actual resulting views (390 and 1440 CSS pixels wide); they are not pixel comparisons with a running .NET deployment.

Local verification: the combined PostgreSQL 18.6 run passed in 13.84 seconds including setup, existing assertions and browser launch; the Chromium journey itself took 4.8 seconds. This adds no routes and changes no application behavior. The differences in administrator authority and draft immutability recorded in [D-P52](../../parity/README.md) continue to apply. This rehearsal is not independent replacement, restore, or production sign-off.

Validation boundary: the local combined `verify:affected` process was killed (exit 137) while regenerating unchanged Prisma inputs; it did not complete. The pinned generator succeeded separately and the exact Angular production build, changed strict TypeScript checks, lint, contracts and 515 unit tests passed. Use the exact commit's hosted static and integration checks to confirm the unmodified build pipeline. The optional Chromium journey is local evidence, not a claim that every CI run executes it.

## Literal search, published scope and the 20-hit boundary

The [source search](https://github.com/nirzaf/AuditSphere/blob/f79de08aeea38d7f080c02f94804ecea6064563d/src/AuditSphereOps.Application/Practice/FirmOperationsServices.cs#L89-L100) matches literal, case-insensitive text in a published document’s title, code or body. The previous Prisma search treated `%` and `_` as patterns. In a synthetic PostgreSQL 18.6 reproduction, a `%_` query returned twenty unrelated entries and omitted the single public title containing the literal pair. The normal application route answered 200 in both cases; the incorrect result content was the failure.

Search now binds the term as data, matches literal text, orders by document code, and retains only the first 20 authorized published rows in PostgreSQL. The unique published-version constraint keeps one hit per document. The previous implementation made four data queries after determining the reader’s audience, including materialization of every matching version. The revised search uses one data query and transfers at most twenty version bodies; no wall-time or production speedup is inferred from that change.

With the same synthetic fixture, the genuine API returned just `LITERAL-21`; an unmatched literal returned no rows, a mixed-case term returned exactly the first twenty of twenty-one public entries in order, and restricted or other-firm entries stayed hidden. The API fixture passed in 7.37 s. A fresh PostgreSQL and Angular/Chromium rehearsal passed in 18.39 s and showed the reader exactly one matching link on screen. The existing flow still proved independently published revisions, changed search content and restricted access. No new HTTP mapping, full replacement certification, deployment or claim of Unicode collation parity is made.

## Published records in staff global search

The [original global search](https://github.com/nirzaf/AuditSphere/blob/f79de08aeea38d7f080c02f94804ecea6064563d/src/AuditSphereOps.Application/Search/GlobalSearchQuery.cs#L201-L205) includes technical-library records. The target reuses its regular published-library search, with the same firm and audience authority, and [rechecks the matching document and version](https://github.com/nirzaf/AuditSphere/blob/f79de08aeea38d7f080c02f94804ecea6064563d/src/AuditSphereOps.Application/Search/GlobalSearchQuery.cs#L250-L268) before returning a hit. A library reader does not need an engagement seat. Existing client, engagement and page scope checks are unchanged.

The [real PostgreSQL fixture](../../../apps/api/tests/technical-library-ui.integration.ts) confirmed the missing global match before the change, then passed in 6.69 s using the same synthetic source. It checked published-version labels, normal navigation links, a Manager-only result, Staff visibility for an all-staff result, no draft result and the first six eligible library matches plus the truncation indicator. This adds one result kind to an existing endpoint; it does not certify every global-search result kind or a live deployment.

See [the selected-revision history read](technical-library-history-reads-2026-12-21.md) for the separate PostgreSQL projection and loopback measurement. The search rules above are unchanged.
