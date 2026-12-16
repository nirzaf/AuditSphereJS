# C24: Client portal branding reads

Compared with .NET `0f5b1fbe7d8bb40e0639ce0dd763d04e47db26a9`: `UiEndpoints.Portal`, `ClientPortalBrandingQuery`, and `ClientPortalBrandingApiTests`. The JS baseline was `3e14eaa71512651de85db526de6165f101a6acd0`.

NestJS serves `GET /api/ui/portal/branding` and `GET /api/ui/portal/branding/{profileId}/logo` for the existing Angular panel. The metadata reveals only the six branding fields. With no stored profile it returns the same default without writing a record. The image read accepts only the current profile of the authorized firm, verifies the stored digest before returning exact PNG bytes, and uses the same no-store, nosniff and digest response headers. Old, foreign and unknown logo IDs cannot retrieve a historical or foreign image.

The target has no firm-bound user record for portal identities, unlike .NET. A valid portal session that has completed its first password setup must have non-revoked memberships in exactly one firm. If multiple firms are possible, the request is denied rather than choosing one. Branding remains a read-only presentation, not evidence of payment, engagement activation, or authority to view client business records. Session/firm and current profile are checked again before a result is returned. No new grants, schema changes, or dependencies.

The existing synthetic HTTP suite `apps/api/tests/portal-auth.integration.ts` exercises these two paths, fallback, image bytes and headers, old and foreign IDs, ambiguous firm, logout, and stored digest mismatch. No live portal, provider, or deployment tested.

Local verification: frozen Bun 1.4.5 install; both Angular production builds; 401 affected tests; four focused Angular branding tests; and the complete portal-auth HTTP suite against a disposable PostgreSQL 18.6 instance. The local suite substituted only Testcontainers startup with a loopback PostgreSQL process; it used the real migration history, API and assertions. The normal hosted fixture is unchanged. Matrix: 460 of 862 API operations mapped, up two. These scoped reads do not complete the portal workflow.
