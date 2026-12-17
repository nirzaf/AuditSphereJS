# Scoped local verification and review of staged client PDFs (17 December 2026)

One additional original operation, POST `/api/ui/pbc-requests/{id}/state`, is available only for the assigned reviewer of an independently authorized simulation. A PDF staged for one current recipient is still just a staged file. Verification creates a separate local object, reads it back and verifies the retained bytes and hash before recording a completed simulation operation. Only that exact version can move from received to under review and then to accepted. The original parked transfer stays parked.

The explicit development profile or isolated test fixture selects an independently approved, scoped and unexpired local policy. Each operation rechecks the current reviewer, active engagement and recipient consent, upload identity, request revision and holds. A fresh preview and reviewed request bind each write. The real PostgreSQL 18.6 integration tests inject a byte mismatch and check rollback, deny stale, unauthorized or revoked decisions, and verify the retained proof independently. The Chromium test downloads and hashes the actual PDF twice, loses the first successful review acknowledgement, recovers it by actor-only receipt lookup and accepts via a distinct reviewed command.

This is not verification by an external storage provider. There is no production setting for this simulation, dispatch, evidence clearance for a procedure or automatic task progression.

This is bounded HTTP coverage on synthetic data. It does not certify a full replacement, enable a provider or deploy the API.
