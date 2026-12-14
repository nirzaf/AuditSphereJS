# AuditSphere UI (ported)

This is the AuditSphere Angular UI (`src/AuditSphereOps.Ui` in the .NET repository at
master 693fb4d), ported unchanged so the layout, colours and behaviour match the source.
It calls the same-origin `/api/ui/*` contract with a cookie session. NestJS serves that
contract as adapters over the domain modules; see `docs/parity/README.md` for which
routes are live.

- `bun run dev:ui` serves it at http://127.0.0.1:4300/ui/ and proxies `/api` to the API on :3000.
- `bun run test:ui` runs its unit tests under Bun.
- `ng build ui` is part of `bun run typecheck` and `bun run build`.

Known state: 2276 of 2281 ported unit tests pass. The 5 failures are all in
`features/accounting/presentation.spec.ts`: the screen now loads a content-review panel for a
saved revision and the spec does not expect that request. This looks like a source-side
spec gap and is tracked in the parity register.

`apps/web` stays in place until every screen it serves has a ported replacement.
