# OPS-04: Observe global queue pauses

Codex's isolated work began at `695a8e0bca91577824ef692368b5726842230c09` after checking incoming signature and archive claims. Scope: the worker's periodic queue reads, its protected metrics and tests, the disposable worker-monitor rehearsal and queue runbook. It does not include release or archive business logic, client UI, Redis settings, queue control, or alert thresholds.

The unmodified worker failed the added protected-scrape assertion: the disposable import queue was paused but exposed no pause value, making it indistinguishable from an open idle queue in the existing queue metrics. The addition uses BullMQ's existing read-only global pause accessor and the same queue sample freshness and authentication. The application never pauses or resumes a queue.

Verification: focused observability unit test, the compiled worker's PostgreSQL/Redis/RustFS monitor rehearsal, existing Redis queue-runtime integration and required repository checks. This is local evidence toward OPS-04/AC-48, not proof of staging alert delivery, production workload or replacement readiness.
