# Workspace provisioning: explicit target routes

The client and engagement workspace routes used to share a dynamic
`:kind` segment. There are now four separate registered operations.
This corrects an inventory blind spot; it is not four new capabilities.
Each route chooses its own target kind. An unsupported route is not
registered. Provisioning accepts the exact target ID, review token,
reviewed flag and reason; callers cannot pass an alternative kind.
The workspace and engagement guards still bind the review token to
the current approved inputs, firm, target kind and identifier.

The synthetic tests exercise real staff sessions with an isolated
PostgreSQL database and a loopback-only identity and Microsoft service
stand-in. They do not establish tenant access, provider health or live
provisioning. Archive activation, dedicated client sites and provider
credentials are outside this change. No storage migration is required.
See [the candidate matrix](../../parity/README.md).
