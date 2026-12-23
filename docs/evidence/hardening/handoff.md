# NestJS backend hardening

Task: make NestJS enforce access and module boundaries without changing business behaviour or the API contract.
Each phase appends its own section. Status: IN_PROGRESS.

## Phase 0 · baseline evidence

### Baseline

- Code: `af90fd3`. Its CI run finished with every job successful, which is the integration-suite baseline. The route
  files were re-checked on `495789c`, which adds no route.
- Local on `af90fd3`: `verify:affected` 667 pass, `lint` and `contracts:check` pass.
- Runtime: Bun 1.5.0, PostgreSQL 18.6 in Testcontainers, a 4-CPU cloud container.
- No failure existed before the change.

### Findings re-checked

| Reported at 374dfb5 | Now |
| :--- | :--- |
| 100+ controllers in one `AppModule` | True |
| No `APP_GUARD` | True |
| About 18 controller classes without `@UseGuards` | 19 classes have at least one unguarded handler; 69 of 1,149 routes |
| `check-boundaries.ts` omits `microsoft365` | True, re-checked in Phase 2 |
| `period-ui-controller.ts` 1,999 lines; `Bun.Image` in evidence readability | Re-checked in Phases 5 and 6 |

### Route inventory and classification

`apps/api/tests/route-baseline.txt` holds one line per route: method, path, handler and access class. Swagger routes are
the only served routes no controller declares. The realtime gateway is not an HTTP route.

| Class | Routes |
| :--- | ---: |
| staff-session | 950 |
| internal-engagement | 117 |
| internal-identity | 15 |
| portal-session | 46 |
| public | 16 |
| setup | 2 |
| staff-or-portal | 2 |
| portal-upload | 1 |

`apps/api/tests/route-access.ts` gives the reason for every handler without a guard. `portal-upload` is an added class:
the PDF chunk route cannot receive the portal session cookie (its path is outside the cookie's scope) and is authorised
by the upload transport cookie, the upload capability and the portal CSRF token.

### Refusal behaviour

`apps/api/tests/route-refusals.integration.ts` calls every route except readiness without a session, with a forged one,
with a wrong origin, with expired and revoked sessions, with the other principal's session and without the CSRF token.
`route-refusals-baseline.txt` pins each status, code, message and cookie name, so later phases cannot change an answer
unnoticed. No route outside the public list served or redirected a refused caller.

Behaviour that is not a 401 or 403, recorded as it is:

- Three portal routes validate before they check the session and answer 400: the journal receipt, first password and
  proposal acceptance.
- The representation routes answer 404 to a forged or expired portal session when the test-only policy is off.
- Document comment, document acknowledgement, first sign-in and the signed-representation upload answer 400 to a forged
  session with an empty body.

### Cost before Phase 1

`scripts/measure-access-cost.ts`, 20 warm-up and 200 measured requests through `inject`, two runs:

| Request | Median ms | p95 ms | Queries per request |
| :--- | ---: | ---: | ---: |
| `GET /api/v1/system/version` | 0.42 / 0.48 | 0.82 / 0.87 | 0 |
| `GET /api/ui/session` | 5.01 / 4.95 | 6.74 / 7.01 | 5 |
| `GET /api/ui/portal/branding` (no grant, 403) | 3.12 / 3.07 | 4.23 / 4.27 | 3 |

### Assumptions

- The parity baseline is the behaviour of `af90fd3`, including the answers listed above.
- The new suite runs in integration shard 3.

### Rollback

Phase 0 adds tests, fixtures, one measurement script and this file. Reverting the commit removes them.
