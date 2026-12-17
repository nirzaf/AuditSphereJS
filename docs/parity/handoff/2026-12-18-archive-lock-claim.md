# Manual archive lock prerequisite

Base 4c6c6a0b. The lifecycle command previously allowed a reasoned approver to archive a countdown engagement without a release or Partner grade. Require the recorded final-package transition and an effective Engagement Partner grade alongside existing scoped authorization. Preserve the immutable release and grade identifiers in the lock evidence.

The server build and focused PostgreSQL lifecycle integration passed. The test covers missing release, missing Partner grade, a synthetic historical release, successful locking and idempotent replay. This does not establish signed-report provenance, a scheduled 60-day lock, or complete archive retention. The final-package workflow remains blocked pending its separate evidence.
