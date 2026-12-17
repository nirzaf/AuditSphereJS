# Lifecycle hold enforcement

Base e0541c8b. Own governance lifecycle.ts, shared lifecycle gate contract and generated schemas, lifecycle integration test and governance documentation. Enforce active holds and archived clients on advancing commands, preserving rejection and return-for-rework paths. No migrations or live changes.

Server build, generated contract/OpenAPI checks and the PostgreSQL lifecycle integration passed, including an active hold and an archived client refusing advancement. No deployment.
