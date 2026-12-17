# Local portal terms and finance activity (17 December 2026)

The first-sign-in POST requires a real completed local first-password rotation and one currently authorized membership with advance clearance. The user explicitly accepts the exact SHA-256 digest of the displayed version and text. The server enforces same-origin and CSRF checks, locks and rechecks the actual membership and session, and retains a linked immutable receipt. A lost response is checked by reading status, not by automatically sending another acceptance. Historical password resets are not backfilled as first sign-ins. The identity path is UNOBSERVED: this is not a Microsoft sign-in claim.

Only operator-configured NATIVE_PORTAL_TERMS_VERSION, NATIVE_PORTAL_TERMS_TEXT and matching NATIVE_PORTAL_TERMS_SHA256 can enable acceptance. No policy is shipped. Missing, inconsistent or superseded policy evidence grants no activity access. There is no automatic migration to updated legal terms.

The client activity GET returns a bounded finance subset under that current authority. It distinguishes posted and marked-sent milestone invoices and recorded receipt dates linked to those invoices. It is not proof of message delivery or bank clearance. Document, upload and engagement-wide activity are not covered. Pages are scoped to a portal session and membership snapshot.

Local verification: migration and restore rehearsal, synthetic portal-auth and fee-payments PostgreSQL integrations, a real Chromium rotation-session consent flow with a deliberately dropped acknowledgement followed by the scoped activity read, 20 focused Angular tests, lint, typed builds, contract/OpenAPI checks and the Bun unit suite. No live terms were accepted or supplied.

This is bounded HTTP coverage on synthetic data. It does not certify a full replacement, enable a provider or deploy the API.
