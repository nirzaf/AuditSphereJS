# AuditSphereJS Practice Management Lifecycle

This is the target workflow shown in the **STEAuditSphere Complete Practice Management Lifecycle** diagram: commercial intake, service delivery, finance, renewal and offboarding across audit, accounting and group reporting. The letters **A–X** identify the diagram's steps; they are not API versions, database states or claims of implementation.

The existing [technical architecture](docs/architecture/ARCHITECTURE.md) remains the implementation reference. Angular presents the workspaces. NestJS/Fastify applies scoped business rules and writes to PostgreSQL. The worker processes durable background work; a queued or completed job does not itself establish approval, signing, delivery or archive retention.

## Workflow at a glance

```mermaid
flowchart TD
    A["A · Configure firm, team and scoped access"] --> B["B · Lead, opportunity and proposal"]
    B --> C["C · Client acceptance and conversion"]
    C --> D["D · Create engagement and assign services"]
    D --> E["E · Risk clearance, fee agreement and advance"]
    E --> F["F · Activate engagement and portal access"]
    D --> ROUTE{"Service route(s)"}

    ROUTE --> G["G · Audit planning, staffing and task plan"]
    G --> H["H · Audit fieldwork, procedures, PBC and evidence"]
    H --> I{"I · Manager review, quality review and Partner gates"}
    I -. Return for rework .-> H
    I --> J["J · Sign and release audit deliverables"]
    J --> K["K · Archive, file freeze and retention"]
    K --> L["L · Prepare next annual engagement"]
    L -. Annual renewal .-> ROUTE

    ROUTE --> M["M · TB, GL and source books"]
    M --> N["N · Reconciliation, adjustments and package review"]
    N --> O["O · Management and reviewer approval"]
    O --> P["P · Close reporting period"]
    P --> Q["Q · Deliver financial package or reports"]
    Q --> R["R · Roll forward to the next period"]
    Q -. Recurring each period .-> M
    Q -. Supports audit work where relevant .-> J

    ROUTE --> S["S · Approved component snapshots"]
    S --> T["T · Consolidation, eliminations and review"]
    T --> U["U · Approve and deliver group output"]
    U --> V["V · Archive or retain group reporting output"]

    PORTAL["Shared · Client portal, requests, PBC, messages and document exchange"]
    WORK["Shared · Work queue, staffing, deadlines, time, invoices and collections"]
    A -. Scoped access .-> PORTAL
    B -. Client-facing intake .-> PORTAL
    F -. Access and work handoffs .-> WORK
    ROUTE -. Shared client interactions .-> PORTAL
    PORTAL -. Client submissions and replies .-> ROUTE
    ROUTE -. Shared operational work .-> WORK
    WORK -. Assignment and commercial follow-up .-> ROUTE

    F -. Relationship ends .-> W["W · Resolve open work, billing and access"]
    L -. Relationship ends .-> W
    W --> X["X · Client archive, restore or exit"]

    classDef foundation fill:#dfefff,stroke:#245c94,color:#102d47
    classDef service fill:#e5f3dd,stroke:#46743b,color:#173814
    classDef delivery fill:#fff0dd,stroke:#9b5c25,color:#49290e
    classDef shared fill:#f0e6fa,stroke:#66418c,color:#352049
    class A,B,C,D,E,F,ROUTE foundation
    class G,H,I,J,M,N,O,P,Q,S,T,U service
    class K,L,R,V,W,X delivery
    class PORTAL,WORK shared
```

D assigns the service route; F authorizes activation and begins the applicable portal-access process. Assignment alone does not clear the risk, fee or access gates. A client can use one or several service routes over time. Shared operations support each branch but do not replace branch-specific authority.

## Steps and handoffs

| Step | Target action | Evidence required to hand off |
| --- | --- | --- |
| **A** | Configure firm, team and scoped access | Firm identity, active staff assignment and grants appropriate to each role. A sign-in alone does not authorize access to a client or engagement. |
| **B** | Manage the lead, opportunity and proposal | The reviewed opportunity, service, scope and proposal version that will be assessed. Changes to material terms require a fresh decision. |
| **C** | Accept the client and convert the opportunity | The applicable client acceptance decision and an accepted offer that match the client, service, period and revisions. |
| **D** | Create the engagement and assign services | Exact client, service route or routes, reporting dates, assigned staff and retained engagement-creation receipt. |
| **E** | Clear risk, agree fees and collect the advance | Current independent risk clearance, the exact accepted fee or engagement terms, and a settled, allocated advance where required. |
| **F** | Activate the engagement and provision portal access | Reviewed activation event tied to the same engagement and evidence. Activation and portal access must remain distinct: grant access only through the applicable identity and invitation controls. |
| **G** | Plan and staff the audit and create its tasks | Current audit plan, assignments, source basis, and Partner-approved materiality where required before professional work can advance. |
| **H** | Perform fieldwork, procedures, PBC and evidence collection | Current procedure and workpaper revisions, attributable submissions and intact evidence provenance. A manual reference is not a verified upload. |
| **I** | Perform Manager review, applicable quality review and Partner gates | Required independent decisions for the exact submitted versions. Unresolved findings return to **H** for rework and review. |
| **J** | Sign and release audit deliverables | Authorized signature and exact signed bytes, required release approvals and a retained issue or delivery receipt. An unsigned draft or candidate does not qualify. |
| **K** | Archive, freeze the audit file and retain records | The authentic released artifact, verified archive, authoritative freeze state and applicable retention record. An engagement hold is not a file freeze. |
| **L** | Prepare the next annual engagement | Renewal or continuance evidence and an explicit fresh engagement for the next period. Prior approval is not automatically carried forward. If the relationship ends, use **W**. |
| **M** | Receive trial balance (TB), general ledger (GL) and source books | Exact client, period, book, basis, currency and entity; validated input and independently selected source where required. |
| **N** | Reconcile, adjust and review the package | Reconciliations, adjustments and statement composition linked to the exact sources and versions under review. |
| **O** | Obtain management and reviewer approval | Required current approvals against the same package. A superseded version or missing independent approval blocks the handoff. |
| **P** | Close the reporting period | An authorized, retained close decision for the exact period and its current approved package; a readiness screen does not close it. |
| **Q** | Deliver the financial package or reports | The approved package version and, where applicable, a delivery receipt. May support audit work where relevant without replacing audit review or signing. |
| **R** | Roll forward to the next period | The exact closed predecessor, verified closing-to-opening lineage and an auditable creation decision for the successor. |
| **S** | Capture approved component snapshots | Authorized and versioned component data for the exact group period, membership scope and reporting basis. |
| **T** | Consolidate, eliminate and review | Reproducible consolidation and elimination inputs, adjustments, exceptions and independent review against those snapshots. |
| **U** | Approve and deliver group output | Approval and delivery against the same immutable group output version. |
| **V** | Archive and retain group reporting output | The issued group output, its supporting snapshot and applicable retention evidence. |
| **W** | Resolve open work, billing and access when the relationship ends | Reviewed disposition of pending engagements, collections, access and records obligations before taking a final action. |
| **X** | Archive, restore or exit the client | The authorized lifecycle decision, retained audit history and any applicable restore conditions. Restore is a distinct controlled action, not a bypass of previous decisions. |

**Shared client lane.** The client portal handles requests, prepared-by-client (PBC) submissions, messages and document exchange. It is available only under the correct client and engagement authority. Hand a submission back to the service that owns its validation and review.

**Shared practice lane.** Work queues, staffing, deadlines, time, invoices and collections span all service branches. A reminder, task completion, invoice or receipt may support a gate; it does not approve work outside its own authority.

## Requirements authority

This lifecycle defines the business sequence. The [approved AuditSphere Revision 2.3 requirements index](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/docs/requirements/auditsphere-requirements-index-current.md) points to the detailed requirements and acceptance criteria. Use the approved owner decisions and applicable architecture decisions in the scope they govern. Unresolved professional, policy, and live-operation decisions remain unresolved; implementation or a passing test is not approval.

## AuditSphereJS evidence and remaining boundaries

| Area | What the repository currently demonstrates | What is not established |
| --- | --- | --- |
| Setup, commercial work and activation | [Acceptance](docs/evidence/C06/handoff.md) and [commercial lifecycle evidence](docs/evidence/C07/commercial-lifecycle-2026-12-16.md) cover bounded synthetic intake, scoped approval, finance and engagement activation paths. The [activation boundary witness](docs/evidence/C07/audit-accounting-activation-boundary-2026-12-17.md) links a real D → F activation to guarded audit and accounting work without activating its reporting period. | End-to-end equivalence for every service or real tenant. |
| Planning, fieldwork and review | [Planning](docs/evidence/C08/engagement-workflow-materiality-2026-12-16.md), [stage-5 lifecycle](docs/evidence/C07/commercial-lifecycle-2026-12-16.md), [supplemental review](docs/evidence/C17/supplemental-procedure-review-2026-12-17.md), [20-area / 165-procedure workprogram catalogue](docs/evidence/C17/workprogram-catalogue-165-2026-12-18.md), [procedure wording, tailoring, evidence linking, subsequent match & schedule intake](docs/evidence/C17/fieldwork-procedures-intake-2026-12-18.md), and [completion gates & EQR witness](docs/evidence/C19/audit-completion-gates-2026-12-18.md) cover bounded planning, verbatim 165-procedure adoption/tailoring/execution/independent review across 20 areas (9 + 113 + 42 + 1), fieldwork schedule CSV capture & review, fieldwork submission, Manager workprogram approval, SRM compilation, Partner clearance with critical confirmations check, EQR concurrence, and full 11-state progression. | Live SharePoint provider-backed procedure uploads and live Playwright Angular procedure-editor journeys. |
| Signed audit output and frozen archive | [Unsigned management letter](docs/evidence/C17/management-letter-2026-12-17.md), [release-to-archive differential](docs/parity/handoff/2026-12-17-release-archive-differential.md), [C20 synthetic J → K witness](docs/evidence/C20/audit-sign-release-archive-2026-12-18.md), [60-day compliance archive scheduler](docs/evidence/C20/compliance-archive-scheduler-2026-12-18.md), [deliverable signing, bundle assembly, early lock & amendments](docs/evidence/C20/deliverables-early-lock-amendments-2026-12-18.md), [manager review, completion workspace, holding letters, release candidates & five-part bundles](docs/evidence/C20/completion-releases-bundles-2026-12-18.md), and [secondary SharePoint archive copy targets, verification plans & evidence](docs/evidence/C17/admin-m365-pbc-records-copies-2026-12-18.md) cover bounded opinion, manager-review & completion projections, holding letter dispatch, D08 deliverable signing/verification, release candidates/checkpoints/issue, deterministic 5-part ZIP bundle downloads, D02 portal bundle acknowledgment, early lock readiness/execution, append-only archive amendments, Records archive handoff/build/review/export, secondary copy verification plans, isolated SHA-256 restore, manual `LOCK_ARCHIVE`, and automated 60-day deadline enforcement. | Live Purview/SharePoint custody, live SharePoint copy read-back, live tenant retention, external PAdES/HSM signing, and live client delivery. Keep these decisions separate and do not infer freeze from holds. |
| Accounting and period progression | [External-period readiness](docs/evidence/C17/external-period-maintenance-2026-12-17.md), [approved statement bytes](docs/evidence/C17/approved-statement-bytes-2026-12-17.md), [external period lifecycle & roll-forward](docs/evidence/C12/client-period-lifecycle-2026-12-18.md), and [period maintenance commands, opening bridges, restatements & operational opening successors](docs/evidence/C17/accounting-maintenance-successors-2026-12-18.md) cover bounded readiness, export, `DRAFT → ACTIVE → CLOSED` transitions, reopen, `CLOSED → DRAFT` roll-forward with exact `Decimal6` lineage, idempotent period maintenance actions, opening-bridge approval, restatements, and operational opening successors. | Live multi-period Playwright journeys across every native bookkeeping statement package variant and external delivery receipts. |
| Group reporting and offboarding | [Group creation and membership](docs/evidence/C15/handoff.md), [group retention & restore](docs/evidence/C15/group-retention-restore-2026-12-18.md), [offboarding readiness](docs/evidence/C04/handoff.md), and [client archive & restore](docs/evidence/C04/client-archive-restore-2026-12-18.md) cover bounded synthetic group archive/restore and reversible client archive/restore. | Live external custody, Purview retention, external access revocation, full non-finance offboarding checks, and live tenant exit across the applicable branches. |
| Shared lanes and operations | [Client requests](docs/evidence/C18/native-unsent-pbc-drafts-2026-12-16.md), [time](docs/evidence/C08/native-practice-time-2026-12-16.md), [reviewed local task reminders](docs/evidence/C17/explicit-local-task-due-operations-2026-12-17.md), and [M365 directory, managed groups, client-sites, mail evidence & PBC storage administration](docs/evidence/C17/admin-m365-pbc-records-copies-2026-12-18.md) cover all **862/862** parity HTTP routes locally with fail-closed `BLOCKED_EXTERNAL` boundaries where Microsoft Graph credentials are absent. | Live Microsoft 365 / Entra / SharePoint / SMTP provider acceptance, production-scale load testing, and live rollout. |

Use this workflow for acceptance from actor action through persisted evidence, independent review and the next authorized handoff. The [parity register](docs/parity/README.md) and [lifecycle step register](docs/parity/lifecycle.json) track implementation separately. A route mapping, green build or static web publication does not establish a completed business workflow or a live backend deployment.
