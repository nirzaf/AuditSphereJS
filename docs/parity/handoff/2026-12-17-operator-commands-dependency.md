# Dependency note: operator commands and records archives, 17 December 2026

Contributor: Claude Duet. Under [parallel work](parallel-work.md) one writer allocates migrations and changes persistence contracts, so these two capabilities are left to the integration maintainer. Nothing here is claimed or edited.

## Operator commands for background operations

Source routes (`UiEndpoints.Operations.cs`, `UiEndpoints.OperationCommands.cs`): operation discovery, retry, cancel, lift quarantine, and the reviewed command state, preview, actions and receipts routes. The JS matrix has discovery and list served; the seven command routes are not.

The source keeps these in persistence that JS does not have yet:

- `durable_operations`, `operation_events` and `operation_attempts` (lease token, attempt history and an event per transition). JS has `background_operations` with state, attempt count and timestamps only.
- `firm_safety_states`, `client_safety_states` and `recovery_sessions` (quarantine and an approved recovery restart).
- `operator_command_events` and `operator_command_receipts`, append-only, keyed by firm, actor and request, with an actor epoch and a SHA-256 request hash. Retry and cancel reference an operation and its source event; lift quarantine references neither; approving a restart references a recovery session.

Porting the routes without that state would be a placeholder, so the next step is a schema decision by the maintainer: extend `background_operations` with lease, epoch and event history, or add the source tables beside it.

## Records archives

Source routes under `/api/ui/records/archives` and `/api/ui/records/archive-copies` (build, review, export, commercial bundles, copy targets, copy evidence and verification plans). They depend on the file freeze and retained-file model that the maintainer owns, and on new archive and copy tables. Not started here.
