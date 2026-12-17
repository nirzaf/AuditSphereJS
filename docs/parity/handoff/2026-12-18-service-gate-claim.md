# Service-specific audit lifecycle gate

Audit-specific lifecycle transitions now require the exact financial-statement audit service route. Other routes and missing legacy routes fail closed until their own approved workflows are implemented. The shared gate code and generated contract descriptions identify the blocker.

The server build, generated schema and OpenAPI checks, focused PostgreSQL lifecycle integration and `verify:affected` passed. The integration covers an authorized internal-audit actor denied the financial-statement audit transition. No other service completion is certified.
