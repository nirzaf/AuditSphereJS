# Revision 2.3 identifier traceability register

Claim by Claude Duet, 18 December 2026, base e49ccec. Source pinned at AuditSphere 1f452b1068fc9efd1fe51c02a2d6eb97b07c2941.

## Owned files

- docs/parity/traceability/ (new directory: extracted identifier snapshot, status register, generated summary)
- scripts/parity/traceability.ts (new: extraction from a local source checkout, summary generation and check)
- tests/traceability-register.test.ts (new unit test)

## Not touched

The parity README, requirements crosswalk, lifecycle register and its validator, the route matrix, migrations, Prisma and CI. The register reads the crosswalk and lifecycle register; it does not edit them. Control-group status stays owned by the crosswalk.

## Planned checks

Identifier counts (24 lifecycle steps, 5 modules, 34 functional groups, 50 control groups, 7 phases, 11 states, 20 areas, 165 procedures, 54 scenarios, 10 decisions); verbatim procedure text, order and due-at against the served workprogram catalogue; every status in the five permitted classes; every scenario marked verified must cite an existing test that names its identifier.
