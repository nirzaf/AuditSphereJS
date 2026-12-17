# Client-request ownership, 17 December 2026

Integration maintainer: AuditSphereJS parity. Base inspected: `7218a4e` (including C02 manual identities, invitations and oversight); take the current branch as the source of truth and rebase before publication. The prior journal download shares no runtime files with that C02 work. Rehearse recovery only in the statement test fixture and keep signing, issue and restoration out of live configuration.

## Next change: contact delegates a request summary

The first contact must already be authorized. A second admitted contact may read a specific summary, not files, client correspondence, finance, or wider access. This change owns the following files for the duration of its implementation. Matrix and registration changes are additive. No branch owns an implementation already landed under a different name.

- `apps/api/src/main.ts`
- `apps/api/tests/fee-payments-ui.integration.ts`
- `apps/ui/src/app/app.routes.ts`
- `apps/ui/src/app/features/engagements/native-portal-text-pbc.ts`
- `apps/ui/src/app/features/engagements/portal-text-pbc-contracts.ts`
- `apps/ui/src/app/features/portal/delegated-pbc-summary.ts`
- `apps/ui/src/app/features/portal/native-portal-text-pbc.ts`
- `apps/ui/src/app/features/portal/native-portal-workspace.ts`
- `apps/ui/src/app/features/portal/pbc-summary-delegation-contracts.spec.ts`
- `apps/ui/src/app/features/portal/pbc-summary-delegation-contracts.ts`
- `apps/ui/src/app/features/portal/pbc-summary-delegation.ts`
- `docs/parity/matrix.tsv`
- `packages/contracts/src/index.ts`
- `packages/server/scripts/provision-local-roles.ts`
- `packages/server/src/index.ts`
- `packages/server/src/modules/practice/native-pbc-text-delegation-controller.ts`
- `packages/server/src/modules/practice/native-pbc-text-delegation.ts`
- `packages/server/src/modules/practice/native-shared-pbc.ts`
- `packages/server/src/modules/practice/public.ts`
- `packages/server/src/modules/reporting/portal-client-workspace.ts`
- `packages/server/src/platform/authorization.ts`
- `prisma/migrations/202612170166_native_pbc_delegation/migration.sql`
- `prisma/schema.prisma`
- `scripts/parity/matrix.ts`
- `scripts/parity/native-portal-pbc-delegation.live.ts`
- `scripts/parity/visual.config.ts`

The migration name is a proposal until the current head is checked. If another author is changing persistence, coordinate before modifying shared files, use a new migration after theirs and never rewrite a published one. Please leave other C02 invitation, directory and identity changes in their original ownership. This work does not change the portal finance controller or package service.

Planned checks: apply against a clean local PostgreSQL database, rehearse service grants and backup restoration, exercise actor and visibility boundaries including revocation through a real synthetic HTTP session and Chromium, then run the UI checks, builds, lint, contract and matrix checks. Record the completed evidence and release ownership in this note with the implementation. No live policy changes, external sends or deployments.

## Verified handoff

The [request summary evidence](../../evidence/C17/primary-reviewed-pbc-delegation-2026-12-17.md) records the local PostgreSQL 18.6 rehearsal, immutable grant/revoke and browser scope checks. Ownership of the listed changes is released with this commit. No production configuration, portal finance controller or package-service change is included. Next independent scope: verify an isolated PDF transfer and separately authorized review using synthetic data only. Leave C02 coordination separate and take the next available migration number after checking main.
