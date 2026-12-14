# Agent skills

Project-scoped Claude Code skills live in `.claude/skills/`, vendored as reviewed copies and pinned in `skills-lock.json`. Claude Code discovers them from that folder; no plugin, symlink or global install is needed. `bun --bun run skills:check` (part of `lint`, so CI runs it) verifies the set.

## Installed set (verified 2026-12-14)

| Skill | Upstream (owner) | Licence | Pinned commit |
| :--- | :--- | :--- | :--- |
| `angular-developer` | `angular/skills` (Angular team, Google; generated from `angular/angular`) | MIT (SKILL.md frontmatter; the mirror repository has no LICENSE file) | `4ff574e61f0a` |
| `nestjs`, `nestjs-feature`, `nestjs-data`, `nestjs-auth`, `nestjs-testing`, `nestjs-production` | `nestjs/agent-skills` (Kamil Myśliwiec, NestJS) | MIT | `5e70f0b0b142` |
| `playwright-cli` | `microsoft/playwright-cli` (Microsoft) | Apache-2.0 | `08f3db174ac0` |
| `impeccable` | `pbakaus/impeccable` (Paul Bakaus), Claude Code variant from `.claude/skills/impeccable` | Apache-2.0 | `f62fb6983478` |
| `web-design-guidelines` | `vercel-labs/agent-skills` (Vercel) | MIT | `18e8440f8e9e` |

Each installed folder was byte-compared with its upstream folder at the pinned commit. Full SHAs and content hashes are in `skills-lock.json`.

Deliberately not installed:

- `angular-new-app` (angular/skills): scaffolds a new workspace with `ng new`, which conflicts with this pinned Bun workspace.
- `dev` (microsoft/playwright-cli): that repository's own contributor skill.
- Every other vercel-labs skill: the user asked for `web-design-guidelines` only; the React, React Native and Vercel deployment skills do not apply.

## Which skill for which job

| Work | Skill | Repository rule that wins on conflict |
| :--- | :--- | :--- |
| Angular components, signals, routing, forms, accessibility | `angular-developer` | Angular 22 rules in `AGENTS.md`; the Angular CLI MCP server for version-specific APIs |
| NestJS controllers, DTOs, modules, guards | `nestjs-feature`, `nestjs-auth` | Business rules stay in `packages/server/src/modules/*` services; thin controllers |
| Persistence | `nestjs-data` (Prisma section only) | Prisma 7 and `platform/unit-of-work.ts`; the Drizzle/TypeORM advice does not apply here |
| Tests | `nestjs-testing` | Runner globs in `AGENTS.md`; Bun test, not Jest |
| Config, logging, health, shutdown | `nestjs-production` | `apps/api/src/main.ts` composition and `docs/guides/09-release-checklist.md` |
| Driving a running app in a browser | `playwright-cli` | The `tests/e2e` Playwright suite stays the CI gate |
| UI review and polish | `web-design-guidelines` first, then `impeccable` (`audit`, `polish`, `harden`, `clarify` only) | AuditSphere's existing look is fixed: refinement only, no redesign, no new palette or fonts |

## Update or restore

```
bunx --bun skills@1.11.0 install --frozen-lockfile          # restore the pinned copies
bunx --bun skills@1.11.0 update -p                          # then review the diff, re-run skills:check
```

Add a skill only from the five approved upstreams in `scripts/verify-agent-skills.mjs`, with `-a claude-code -p --copy --no-telemetry --no-gitignore`, record it here and extend the allowlist in the same change. Skills run with full agent permissions: read the diff before committing an update.
