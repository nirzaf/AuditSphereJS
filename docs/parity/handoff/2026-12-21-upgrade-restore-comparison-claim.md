# OPS-01 / OPS-03: verify both logical restore points

Integration maintainer, 21 December 2026. Base `781251f18c4d75e21d0d09cce3326b8c20e546dd`.

Owned: `scripts/parity/rehearse-upgrade.ts`, `docs/runbooks/local-services.md`, the associated `docs/evidence/C26` note, and its checklist link only. No schema, application routes, live access, staging settings, or changes to other work lanes.

Verify that the forward backup restores both synthetic tenant records and the complete upgraded migration history, in addition to the retained receipts. Recheck that restoring the older backup to a separate database did not alter the upgraded source. Run the normal rehearsal, lint, affected checks, contracts and workflow inventory. This is synthetic logical PostgreSQL recovery, not a measured staging RPO/RTO or .NET migration.
