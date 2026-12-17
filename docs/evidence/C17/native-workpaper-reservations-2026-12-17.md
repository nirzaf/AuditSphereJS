# Retained workpaper reservations (17 December 2026)

Two original HTTP operations have partial equivalents: POST /api/ui/engagements/:id/locks and POST /api/ui/locks/:id/release. The document key must be the exact scoped UUID of a retained, editable workpaper. This is not a file freeze, professional hold, external document lock or source-wide editing guarantee.

## Invariants

Acquisition requires the existing edit checks plus an explicit WORKPAPER_RESERVE grant. The holder can obtain the same reservation again. A current authorized holder can release a prior-session reservation; breaking another person's reservation is restricted to the explicit approver path. Release never removes professional holds or grants edit access. PostgreSQL serializes reservations, releases and new C17 command rows against the same scope. The append-only history and current cookie session/epoch check protect save, discard and submit, including a command previewed before another editor acquired the reservation. Historical commands were not rewritten.

The built UI reads the scoped reservation state, blocks conflicting edits, and checks the retained state rather than resending a write after a lost acknowledgement.

## Local evidence

Synthetic PostgreSQL 18.6 migration, role and restore rehearsal; full period-intake and workflow-template integration cases; built Chromium with two staff sessions and a deliberately dropped acquire response; 69 focused Angular tests, production Angular build, server build and 483 Bun tests passed. These checks cover replay, competing holders and direct database rejection as well as the continued exclusion of unsupported review evidence. Contract, OpenAPI, matrix and workflow checks were run locally. No provider or live deployment was exercised.
