# Client portal: first-sign-in evidence storage (partial)

Source: `AuditSphere` at `5f14f0b65e862b23139b0556d178a762ef26ddd4`,
`ClientPortalService.CompleteFirstSignInAsync` and `DeriveIdentityPathAsync`
(blob `bd7b4f09784a51586121c4d4adf818bb327eef65`).

Migration `202612160102` adds an append-only terms receipt. Unlike a staff
identity, a portal principal may belong to more than one firm. The receipt
therefore references the same membership on both sides of its scope and user
foreign keys, with a unique receipt per firm and portal principal. It records a
non-blank terms version, identity path and completion time. Provisioned members
require an observation no later than completion; other paths cannot carry one.

The portal authentication suite exercises those constraints, concurrent writes,
and rejected updates, deletes and truncation using synthetic identities. Run
`bun test --tsconfig-override=tsconfig.tests.json ./apps/api/tests/portal-auth.integration.ts`
after building the server with Docker available. The local equivalent used
PostgreSQL 18.6 and Fastify with only the container startup adapted for loopback.

This is storage only. There is no new HTTP route, permission or client write
enabled. An authorized writer must still verify a live portal session and
current exact membership, derive a trustworthy identity path and verify a
post-provision Microsoft sign-in when required. Local password completion,
an absent provider integration or a matching email address is not proof. A
duplicate acknowledgment may be replayed only after checking the exact receipt.
The earlier application can ignore the new table; retain it during rollback.

Local result: the authenticated portal suite passed (10.49 s), including
nonblank terms, mismatched actor/scope, invalid observations and the insert
race. The forced TypeScript build, 409 Bun tests and 97 Angular web tests
passed sequentially. An earlier overlapping compiler run was killed and two
CSV load tests timed out; no timeout, check or source guard was loosened.
