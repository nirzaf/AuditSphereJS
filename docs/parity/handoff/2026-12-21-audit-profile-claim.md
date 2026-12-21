# M2-07 audit reporting profile

Integration maintainer on main at 781251f18c4d75e21d0d09cce3326b8c20e546dd (2026-12-21), compared with read-only AuditSphere master 1f452b1068fc9efd1fe51c02a2d6eb97b07c2941 (2026-12-17), ClientAccountingService.Capabilities.cs. Claim prisma/schema.prisma, prisma/migrations/202612210001_audit_reporting_profile/migration.sql, packages/server/src/index.ts, packages/server/src/modules/governance/{audit-reporting-profile.ts,README.md}, tests/canonical-state-derivation.integration.ts, docs/evidence/{T088,T156}/handoff.md and docs/parity/{requirements-html-checklist,requirements-crosswalk}.md. Check scoped creation, version conflicts, independent acceptance, retention, invalid inputs, migration replay and lifecycle compatibility. No professional or live acceptance inferred.

Also own packages/server/scripts/provision-local-roles.ts and scripts/parity/rehearse-upgrade.ts for least-privilege read and append coverage of these two tables.

Released after [local checks](../../evidence/T088/handoff.md#2026-12-21--m2-07-audit-reporting-profile-evidence). Pending explicit planning review, renewal and professional adoption.
