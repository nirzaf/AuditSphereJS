# M2-07 audit reporting profile workflow

Integration maintainer from b81896f0. Claim packages/server/src/modules/governance/{audit-reporting-profile,audit-plan,planning-ui-controller}.ts and README.md, apps/ui/src/app/features/audit/{plan,plan-contracts,reporting-profile,reporting-profile.spec}.ts, tests/canonical-state-derivation.integration.ts, scripts/parity/plan-renewal.live.ts, docs/evidence/{T088,T156}/handoff.md and docs/parity/{requirements-html-checklist,requirements-crosswalk}.md. Connect the existing internal profile service for authorized staff, restricting evidence entry to an independent method-owner reference. Verify scoped read and write, failure recovery, concurrency, browser workflows, T088, lint, builds and tests.

Released after [local verification](../../evidence/T088/handoff.md#2026-12-21--m2-07-reporting-profile-workspace). Legacy coverage, D03 and post-managerial recovery remain open.
