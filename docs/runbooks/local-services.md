# Local dependency services

These containers are local development dependencies only. PostgreSQL, Redis and Mailpit images are pinned by version and immutable Linux/amd64 digest. Mailpit captures SMTP messages in memory; it does not deliver them externally. Compose binds SMTP and its viewing interface to loopback.

## Start

```powershell
bun --bun run setup:local
bun --bun run infra:up
docker compose ps
```

PostgreSQL is available at `127.0.0.1:5432`, Redis at `127.0.0.1:6379`, RustFS at `127.0.0.1:9000` (console `:9001`), Mailpit SMTP at `127.0.0.1:1025`, and the Mailpit viewer at `http://127.0.0.1:8025`.

## Stop without deleting data

```powershell
docker compose stop
```

Starting again with `bun --bun run infra:up` preserves named PostgreSQL, Redis and RustFS volumes. Mailpit messages are intentionally ephemeral. `docker compose down` removes containers and the network but keeps named volumes; do not use `docker compose down --volumes` unless you intentionally want to erase local database, queue and object data.

## Verify isolated test services

```powershell
bun --bun run verify:task -- T013
```

The task verifier starts disposable PostgreSQL, Redis and Mailpit containers with dynamic ports, checks actual server versions/configuration, sends only a synthetic SMTP message, and tears the containers down. It does not use or delete the persistent Compose volumes.

## Isolated schema upgrade rehearsal

Run `bun --bun run migration:rehearse` from the workspace root with Bun 1.5.0, installed dependencies and a local Docker engine reachable on loopback. The script creates a disposable PostgreSQL 18.6 container. It does not accept a target URL. Its generated role credentials and Prisma configuration stay in a private scratch directory under ignored `dist` and are removed after the run.

The script deploys reviewed migrations through `202612150017_fee_invoice_drafting`, seeds two synthetic tenants with the same client name, and dumps that database before applying the remaining migrations. It replays deployment, checks existing migration checksums, compares tenant identifiers, document references and decimal strings, and inspects role privileges. It then dumps the upgraded database and restores each dump into a separate database in the same disposable instance. The old copy must match its original history and data. The forward copy must retain the full upgraded migration history, both tenants’ records, and the selected reminder and catalogue receipts. The script rechecks the upgraded database after both restores and reports measured dump and restore durations.

The script also makes a third restore from the old dump, applies the same migrations to that copy, and repeats the deployment. It compares both tenants’ trial balances and historical receivables and all recorded migration checksums with the original upgraded database. The redeployed copy must not recreate reminder receipts recorded after the backup. The old checkpoint, forward checkpoint and upgraded source are rechecked separately.

Use the results for this additive upgrade only. The fixture contains no production or .NET data. It cannot measure migration throughput, recover writes made after the backup, restore provider objects or establish that an older application binary can run against the newer schema. All copies are on one PostgreSQL instance: this does not prove cluster-level disaster recovery, application restart or independent backup custody.
