# Revision 2.3 controls and scenarios

[Source catalogue](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-catalog-domain-glossary-current.md). Links to the preserved v2.1 text identify the closest topic. Each scenario still requires observed evidence. M1 is commercial, M2 governance, M3 fieldwork, M4 reporting and M5 practice.

| Control | Group | Owner | v2.1 topic | Target | Scenarios or scope | Evidence |
|---|---|---|---|---|---|---|
| ARCH-01 | Runtime and dependency boundaries | Shared | [L68](../requirements/CURRENT.md#L68) | Platform | AC-54 | Unverified |
| ARCH-02 | Version baseline and compatibility | Shared | [L68](../requirements/CURRENT.md#L68) | Platform | AC-53 | Unverified |
| ARCH-03 | Financial ownership and reporting identity | Shared | [L264](../requirements/CURRENT.md#L264) | Platform | AC-13, AC-29 | Unverified |
| ARCH-04 | Relationships and database invariants | Shared | [L68](../requirements/CURRENT.md#L68) | Platform | AC-05, AC-19, AC-43 | Unverified |
| ARCH-05 | Protected command contract | Shared | [L584](../requirements/CURRENT.md#L584) | Platform | AC-45 | Unverified |
| ARCH-06 | Transactions and recoverable external effects | Shared | [L584](../requirements/CURRENT.md#L584) | Platform | AC-14, AC-32, AC-44, AC-45 | Unverified |
| CTRL-01 | Approval dependency and invalidation matrix | Shared | [L584](../requirements/CURRENT.md#L584) | C08 | AC-02, AC-24 | Unverified |
| CTRL-02 | Dashboard and task behavior | Shared | [L134](../requirements/CURRENT.md#L134) | C08 | AC-12, AC-51 | Unverified |
| M1-01 | Client profiles and communication routing | M1 | [L390](../requirements/CURRENT.md#L390) | C04 | AC-50 | [Partial checks](progress.md) and [CRM scope](../evidence/T053/handoff.md) |
| M1-02 | Quotation and proposal versions | M1 | [L399](../requirements/CURRENT.md#L399) | C05 | AC-01, AC-02, AC-50 | Unverified |
| M1-03 | Independent dual-key acceptance | M1 | [L409](../requirements/CURRENT.md#L409) | C06 | AC-01, AC-02 | [Partial approval display](../evidence/C07/handoff.md) |
| M1-04 | Engagement Letter and agreed terms | M1 | [L415](../requirements/CURRENT.md#L415) | C07 | AC-03, AC-52 | [Partial letter evidence](../evidence/C07/handoff.md) |
| M1-05 | Advance and activation handoff | M1 | [L423](../requirements/CURRENT.md#L423) | C07 | AC-04, AC-05 | [Activation](../evidence/C07/handoff.md) and [recall](../evidence/T020/handoff.md), partial |
| M1-06 | Onboarding outcomes and recovery | M1 | [L136](../requirements/CURRENT.md#L136) | C07 | AC-06 | Unverified |
| M2-01 | Acceptance continuance and independence | M2 | [L440](../requirements/CURRENT.md#L440) | C06 | AC-07 | [Partial checks](progress.md) |
| M2-02 | Roles assignment and independent review | M2 | [L57](../requirements/CURRENT.md#L57) | C02 | AC-09, AC-22 | [Grant windows for cash reviews, settlements, partner templates and task assignments](../evidence/T021/handoff.md), broader role parity unverified |
| M2-03 | Quality-review applicability | M2 | [L509](../requirements/CURRENT.md#L509) | C19 | AC-10 | Unverified |
| M2-04 | Capacity calendar and deadlines | M2 | [L448](../requirements/CURRENT.md#L448) | C08 | AC-11 | Unverified |
| M2-05 | Workspace and reusable templates | M2 | [L454](../requirements/CURRENT.md#L454) | C08 | AC-12, AC-46 | [Private taxonomy only](../evidence/T064/handoff.md); [165-procedure Revision 2.3 template adoption & tailoring](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| M2-06 | Materiality and risk policy | M2 | [L466](../requirements/CURRENT.md#L466) | C16 | AC-08, AC-09 | [Partial, policy and grant checks](../evidence/T088/handoff.md) and [staff plan, reviewed period calculations, stale routing and decision receipts](../evidence/T086/handoff.md), [reviewed risk identification, assessment, independent clearance and owner assignment](../evidence/T087/handoff.md) |
| M2-07 | Planning approval and applicability | M2 | [L179](../requirements/CURRENT.md#L179) | C08 | AC-07, AC-29, AC-52 | Unverified |
| M3-01 | TB and GL intake with accountable mapping | M3 | [L487](../requirements/CURRENT.md#L487) | C09 | AC-13, AC-14, AC-15, AC-16 | [Partial TB intake](../evidence/C09/handoff.md), [period mapping, allocation comparison and approval](../evidence/C10/handoff.md) |
| M3-02 | Adjustments and the financial close bridge | M3 | [L264](../requirements/CURRENT.md#L264) | C11 | AC-17 | [Journal review, reversals and adjusted snapshots](../evidence/C11/handoff.md), management decisions open |
| M3-03 | Authorized native client bookkeeping | M3 | [L485](../requirements/CURRENT.md#L485) | C12 | AC-18, AC-19 | [Period creation only](../evidence/C09/handoff.md) |
| M3-04 | Reconciliations and movement schedules | M3 | [L487](../requirements/CURRENT.md#L487) | C13 | AC-20 | [Partial. Retained reconciliation and valuation inspection, valuation previews](../evidence/C09/handoff.md). Independent control and movement schedules remain open. |
| M3-05 | Workprogram evidence and sampling | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | AC-12, AC-21 | [Reviewed procedure risk links and workpaper creation, inspection, drafting and submission](../evidence/C17/handoff.md); [complete 20-area / 165-procedure catalogue & execution](../evidence/C17/workprogram-catalogue-165-2026-12-18.md). Sampling covered by pure/unit tests. |
| M3-06 | PBC and controlled confirmations | M3 | [L520](../requirements/CURRENT.md#L520) | C18 | AC-23 | [Critical manual confirmation completion clearance gate](../evidence/C19/audit-completion-gates-2026-12-18.md); external dispatch unverified |
| M3-07 | Review points and completion | M3 | [L509](../requirements/CURRENT.md#L509) | C19 | AC-22, AC-24 | [Manager approval, SRM, Partner clearance, EQR concurrence & review notes](../evidence/C19/audit-completion-gates-2026-12-18.md) |
| M3-08 | Group consolidation without component mutation | M3 | [L485](../requirements/CURRENT.md#L485) | C15 | AC-36, AC-37, AC-38 | [Partial internal package submission, restricted run, delivery and advanced execution evidence](../evidence/C15/handoff.md). Full scenarios unverified. |
| M4-01 | Complete financial statement package | M4 | [L264](../requirements/CURRENT.md#L264) | C10 | AC-16, AC-26, AC-27, AC-29, AC-38 | [Allocation and layout vectors, primary statements, notes, equity and cash schedules, single-period draft presentation, publication, package calculation digests, worker-built drafts, retained canonical text, staff workbook, controlled workbook, Word and PDF download, period links, comparative selection, two-period source manifests and saved staff drafts, retained evidence index, reconciliation inspection, preparation safeguards and validation status, GL and FX digests, independent cash decisions, candidate promotion, three-format composition, nine-step staff decision chain with persisted predecessor checks and recovery after grant changes, paginated queue with both cash approvals and sibling access checks and signed-in client acknowledgement of single-period and comparative package figures and separate single-period and comparative sealed report approval, replay, specialist preparation, period revision history and retained input inspection](../evidence/C10/handoff.md), full package approval and release unverified |
| M4-02 | Output formats and version identity | M4 | [L539](../requirements/CURRENT.md#L539) | C20 | AC-28 | Unverified |
| M4-03 | Prerequisites before report signing | M4 | [L286](../requirements/CURRENT.md#L286) | C20 | AC-23, AC-25 | [Completion gates, manager review, holding letter dispatch, LOR verification & report authorization](../evidence/C20/completion-releases-bundles-2026-12-18.md) |
| M4-04 | Opinion and report construction | M4 | [L529](../requirements/CURRENT.md#L529) | C20 | AC-26, AC-52 | [Partner opinion recording & UI route](../evidence/C20/audit-sign-release-archive-2026-12-18.md) |
| M4-05 | Signature and seal contract | M4 | [L539](../requirements/CURRENT.md#L539) | C20 | AC-30 | [D08 image signature, deliverable signing & signature verification](../evidence/C20/deliverables-early-lock-amendments-2026-12-18.md); external PAdES/HSM unverified |
| M4-06 | Financial package fee note and final bundle sequence | M4 | [L539](../requirements/CURRENT.md#L539) | C20 | AC-31 | [Release candidate, checkpoint verification, 5-part ZIP bundle & final 50% invoice check](../evidence/C20/completion-releases-bundles-2026-12-18.md) |
| M4-07 | Release delivery and client freeze | M4 | [L286](../requirements/CURRENT.md#L286) | C20 | AC-32, AC-33 | [Deliverable bundle download, D02 portal bundle acknowledgment & upload freeze](../evidence/C20/completion-releases-bundles-2026-12-18.md); live email delivery unverified |
| M4-08 | Archive assembly retention and corrections | M4 | [L548](../requirements/CURRENT.md#L548) | C21 | AC-34, AC-35 | [Records archive, early lock, append-only archive amendments & 60-day lock scheduler](../evidence/C20/deliverables-early-lock-amendments-2026-12-18.md); live Purview/SharePoint unverified |
| M5-01 | Time budget and rate history | M5 | [L558](../requirements/CURRENT.md#L558) | C23 | AC-11, AC-39 | Unverified |
| M5-02 | Financial metric definitions | M5 | [L558](../requirements/CURRENT.md#L558) | C23 | AC-39, AC-40 | Unverified |
| M5-03 | Fee agreements invoice lifecycle and allocations | M5 | [L423](../requirements/CURRENT.md#L423) | C07 | AC-04, AC-05, AC-31, AC-41 | [Partial](../evidence/C07/handoff.md) |
| M5-04 | Firm ledger and period control | M5 | [L571](../requirements/CURRENT.md#L571) | C22 | AC-42 | Unverified |
| M5-05 | Management reports and reconciliation | M5 | [L571](../requirements/CURRENT.md#L571) | C22 | AC-41, AC-42 | Unverified |
| SEC-01 | Session identity and authorization coverage | Shared | [L57](../requirements/CURRENT.md#L57) | C01 | AC-06, AC-10, AC-43, AC-44 | [Partial portal checks](../evidence/T020/handoff.md) |
| SEC-02 | Microsoft 365 and SharePoint boundaries | Shared | [L454](../requirements/CURRENT.md#L454) | C03 | AC-46 | Unverified |
| SEC-03 | Document privacy and safe handling | Shared | [L499](../requirements/CURRENT.md#L499) | C18 | AC-33, AC-47 | Unverified |
| OPS-01 | Deployment and configuration | Shared | [L68](../requirements/CURRENT.md#L68) | C26 | AC-49, AC-53 | [Partial build and role checks](../evidence/C26/handoff.md) |
| OPS-02 | Proposed operating envelope | Shared | [L68](../requirements/CURRENT.md#L68) | C26 | AC-48 | Unverified |
| OPS-03 | Backup restore and durable evidence | Shared | [L548](../requirements/CURRENT.md#L548) | C26 | AC-49 | [Synthetic PostgreSQL restore only](../evidence/C26/handoff.md) |
| OPS-04 | Monitoring and support actions | Shared | [L68](../requirements/CURRENT.md#L68) | C26 | AC-48 | Unverified |
| UX-01 | Usability and accessibility | Shared | [L42](../requirements/CURRENT.md#L42) | C01 | AC-11, AC-47, AC-51 | [Partial checks](progress.md) |
| WF-01 | Planning & Risk Assessment | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 9 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-02 | Cash & Bank | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 8 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-03 | Trade Receivables | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 9 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-04 | Inventory | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 8 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-05 | Revenue / Sales | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 8 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-06 | Purchases & Trade Payables | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 8 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-07 | Fixed Assets | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 9 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-08 | Expenses | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 9 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-09 | Payroll | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 8 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-10 | Loans & Borrowings | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 9 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-11 | Equity / Share Capital | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 7 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-12 | Related Parties | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 7 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-13 | Tax & Statutory Liabilities | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 7 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-14 | Journal Entries & Fraud | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 8 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-15 | Analytical Review | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 8 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-16 | Going Concern | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 9 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-17 | Subsequent Events | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 8 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-18 | Financial Statements & Disclosures | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 9 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-19 | Audit Differences & Adjustments | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 7 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |
| WF-20 | Final Completion & Audit Report | M3 | [L499](../requirements/CURRENT.md#L499) | C17 | 10 procedures | [Partial (catalog & lifecycle API verified)](../evidence/C17/workprogram-catalogue-165-2026-12-18.md) |

## Source scenario index

| Scenario | Controls |
|---|---|
| [AC-01](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1245) | M1-02, M1-03 |
| [AC-02](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1246) | M1-02, M1-03, CTRL-01 |
| [AC-03](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1247) | M1-04 |
| [AC-04](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1248) | M1-05, M5-03 |
| [AC-05](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1249) | M1-05, M5-03, ARCH-04 |
| [AC-06](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1250) | M1-06, SEC-01 |
| [AC-07](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1251) | M2-01, M2-07 |
| [AC-08](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1252) | M2-06 |
| [AC-09](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1253) | M2-02, M2-06 |
| [AC-10](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1254) | M2-03, SEC-01 |
| [AC-11](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1255) | M2-04, M5-01, UX-01 |
| [AC-12](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1256) | M2-05, M3-05, CTRL-02 |
| [AC-13](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1257) | M3-01, ARCH-03 |
| [AC-14](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1258) | M3-01, ARCH-06 |
| [AC-15](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1259) | M3-01 |
| [AC-16](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1260) | M3-01, M4-01 |
| [AC-17](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1261) | M3-02 |
| [AC-18](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1262) | M3-03 |
| [AC-19](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1263) | M3-03, ARCH-04 |
| [AC-20](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1264) | M3-04 |
| [AC-21](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1265) | M3-05 |
| [AC-22](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1266) | M3-07, M2-02 |
| [AC-23](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1267) | M3-06, M4-03 |
| [AC-24](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1268) | M3-07, CTRL-01 |
| [AC-25](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1269) | M4-03 |
| [AC-26](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1270) | M4-01, M4-04 |
| [AC-27](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1271) | M4-01 |
| [AC-28](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1272) | M4-02 |
| [AC-29](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1273) | ARCH-03, M2-07, M4-01 |
| [AC-30](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1274) | M4-05 |
| [AC-31](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1275) | M4-06, M5-03 |
| [AC-32](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1276) | M4-07, ARCH-06 |
| [AC-33](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1277) | M4-07, SEC-03 |
| [AC-34](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1278) | M4-08 |
| [AC-35](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1279) | M4-08 |
| [AC-36](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1280) | M3-08 |
| [AC-37](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1281) | M3-08 |
| [AC-38](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1282) | M3-08, M4-01 |
| [AC-39](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1283) | M5-01, M5-02 |
| [AC-40](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1284) | M5-02 |
| [AC-41](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1285) | M5-03, M5-05 |
| [AC-42](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1286) | M5-04, M5-05 |
| [AC-43](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1287) | SEC-01, ARCH-04 |
| [AC-44](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1288) | SEC-01, ARCH-06 |
| [AC-45](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1289) | ARCH-05, ARCH-06 |
| [AC-46](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1290) | SEC-02, M2-05 |
| [AC-47](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1291) | SEC-03, UX-01 |
| [AC-48](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1292) | OPS-02, OPS-04 |
| [AC-49](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1293) | OPS-01, OPS-03 |
| [AC-50](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1294) | M1-01, M1-02 |
| [AC-51](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1295) | CTRL-02, UX-01 |
| [AC-52](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1296) | M1-04, M2-07, M4-04 |
| [AC-53](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1297) | OPS-01, ARCH-02 |
| [AC-54](https://github.com/nirzaf/AuditSphere/blob/4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1298) | ARCH-01 |
