# Claim: AC-35 stored report-byte tamper visibility (2026-12-19)

Base: `837af414`. Writer: lead. Scope: `apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` only.

The existing [AC-35] test now corrupts the retained `AuditOpinionRecord.reportBytes` and matching `reportDigest` (temporarily disabling the append-only trigger), calls the staff signature verification route and asserts `state: ALTERED` with a failure message; it then restores the exact original bytes and digest and confirms the verification state returns to NOT_CERTIFICATE_SIGNED. The new assertions run inside the existing 9.2-second PostgreSQL/Fastify suite.

Remaining: this simulates a retained-row tamper, not object-storage tampering, and requires temporarily disabling the immutable trigger in the test. No reissued/supplementary document link exists yet. AC-35 remains Partial. No external provider or decision is claimed.
