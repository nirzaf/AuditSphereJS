# Compatibility and foundation handoff

Scope: continuation of the supplied task pack. Requirements remained unchanged. Microsoft Entra ID/Graph and SharePoint/OneDrive supersede earlier production storage choices. STE color tokens are exact; the supplied AVIF logo is copied without cropping or recoloring.

Commands/evidence: `pnpm verify:all` with RUN_LIVE_E2E=1 (local-verification.txt); fresh PostgreSQL Testcontainers migration (empty-database-test.txt); `pnpm build:linux` (linux-build.txt); `pnpm smoke:linux` (linux-smoke.json); registry engine/peer/license metadata and before/after advisories under ../T005; targeted database role and outbox reconstruction checks; existing large-import/lease integration tests.

Migrations: 202610010003_entra_identity and 202610010004_durable_import_outbox are additive and applied locally. Earlier migrations/data remain intact. Role provisioning is restricted to the named local database, and generated runtime credentials are only in ignored .env. Production TLS and least-privilege provisioning still require deployment verification.

Task review: executable foundation and technical slice evidence is not business acceptance. The source, lockfile and evidence freeze is recorded in [the 2026-10-02 hosted run](hosted-run-2026-10-02.md). T006 production region/retention/signing details, real Microsoft tenant acceptance, and the full professional-methodology/recovery gates remain outstanding. The hosted compatibility checks passed; there was no production migration, external mail, signing or application deployment.

### 2026-12-19 — Bun 1.5.0 runtime upgrade

The pinned runtime moved from Bun 1.4.5 to Bun 1.5.0, including the container digest, six CI setup steps, `bun-types` and the lockfile. Bun 1.5's new DEFLATE codec changed the compressed bytes of the three generated TB XLSX fixtures, so those containers and their manifest digests were regenerated without changing any workbook content. See [the upgrade evidence](bun-1.5-upgrade-2026-12-19.md).
