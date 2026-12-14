/**
 * The source's client acceptance question banks (QuestionnaireSeed), copied verbatim: the CE
 * onboarding bank answered by a new client and the RV delta bank answered at continuance, with
 * each question's adverse answer and whether a change escalates (docs/parity C06, D-P9).
 */
export type AcceptanceBank = 'CE' | 'RV';
export type AcceptanceQuestion = {
  readonly bank: AcceptanceBank; readonly code: string; readonly section: string; readonly prompt: string; readonly category: string;
  readonly answerType: 'BOOLEAN' | 'TEXT'; readonly requiresEvidence: boolean; readonly adverseAnswer: 'YES' | 'NO' | null;
  readonly escalatesOnChange: boolean; readonly sortOrder: number; readonly templateVersion: string;
};
type Row = Omit<AcceptanceQuestion, 'bank' | 'templateVersion'>;

export const acceptanceTemplates = {
  CE: { version: '1.0', name: 'Client Acquisition & Evaluation Bank (CE-62)' },
  RV: { version: '1.1', name: 'Continuance & Review Question Bank (RV-30)' },
} as const;

const ce: Row[] = [
  { code: "CE-001", section: "A.1", prompt: "Has the client's legal existence been verified?", category: "Identity", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 1 },
  { code: "CE-002", section: "A.1", prompt: "Is the registered address verified?", category: "Identity", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 2 },
  { code: "CE-003", section: "A.1", prompt: "Are directors/key officers identified?", category: "Identity", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 3 },
  { code: "CE-004", section: "A.1", prompt: "Are authorized signatories identified?", category: "Identity", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 4 },
  { code: "CE-005", section: "A.1", prompt: "Is the client's business activity clearly understood?", category: "Identity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 5 },
  { code: "CE-006", section: "A.1", prompt: "Are all material jurisdictions of operation known?", category: "Identity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 6 },
  { code: "CE-010", section: "A.2", prompt: "Is the full ownership structure documented?", category: "Ownership", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 10 },
  { code: "CE-011", section: "A.2", prompt: "Are ultimate beneficial owners identified where required?", category: "Ownership", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 11 },
  { code: "CE-012", section: "A.2", prompt: "Can beneficial ownership be independently verified to a reasonable level?", category: "Ownership", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 12 },
  { code: "CE-013", section: "A.2", prompt: "Are nominees, trusts or layered entities involved?", category: "Ownership", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 13 },
  { code: "CE-014", section: "A.2", prompt: "Has ownership changed materially in the last 12 months?", category: "Ownership", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 14 },
  { code: "CE-015", section: "A.2", prompt: "Is the ownership structure unusually complex relative to business purpose?", category: "Ownership", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 15 },
  { code: "CE-020", section: "A.3", prompt: "Are there known integrity concerns involving owners/directors/senior management?", category: "Integrity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 20 },
  { code: "CE-021", section: "A.3", prompt: "Has management previously provided misleading or inconsistent information?", category: "Integrity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 21 },
  { code: "CE-022", section: "A.3", prompt: "Is management willing to correct identified accounting errors?", category: "Integrity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 22 },
  { code: "CE-023", section: "A.3", prompt: "Does management accept responsibility for the financial statements?", category: "Integrity", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 23 },
  { code: "CE-024", section: "A.3", prompt: "Is management cooperative with information requests?", category: "Integrity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 24 },
  { code: "CE-025", section: "A.3", prompt: "Are there unexplained adverse media or serious reputation concerns?", category: "Integrity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 25 },
  { code: "CE-030", section: "A.4", prompt: "Has required KYC/CDD been completed?", category: "AML", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 30 },
  { code: "CE-031", section: "A.4", prompt: "Are any owners/controllers/directors PEPs or close associates?", category: "AML", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 31 },
  { code: "CE-032", section: "A.4", prompt: "Are there sanctions matches requiring legal/compliance action?", category: "AML", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 32 },
  { code: "CE-033", section: "A.4", prompt: "Does the client operate in a high-risk sector/jurisdiction?", category: "AML", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 33 },
  { code: "CE-034", section: "A.4", prompt: "Is expected transaction behavior consistent with the stated business?", category: "AML", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 34 },
  { code: "CE-035", section: "A.4", prompt: "Is source of funds/source of wealth satisfactorily understood?", category: "AML", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 35 },
  { code: "CE-036", section: "A.4", prompt: "Are there unexplained cash-intensive or complex transactions?", category: "AML", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 36 },
  { code: "CE-037", section: "A.4", prompt: "Have material beneficial-ownership changes been screened?", category: "AML", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 37 },
  { code: "CE-040", section: "A.5", prompt: "Has professional clearance from the predecessor auditor been sought and received?", category: "AuditorHistory", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 40 },
  { code: "CE-041", section: "A.5", prompt: "Did the predecessor report any reasons not to accept the engagement?", category: "AuditorHistory", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 41 },
  { code: "CE-042", section: "A.5", prompt: "Were there accounting or audit disagreements with the prior auditor?", category: "AuditorHistory", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 42 },
  { code: "CE-043", section: "A.5", prompt: "Were prior-year audit reports modified, qualified or disclaimed?", category: "AuditorHistory", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 43 },
  { code: "CE-044", section: "A.5", prompt: "Has the client frequently changed auditors?", category: "AuditorHistory", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 44 },
  { code: "CE-050", section: "A.6", prompt: "Are historical financial statements available and reviewed?", category: "Financial", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 50 },
  { code: "CE-051", section: "A.6", prompt: "Are there material going-concern indicators?", category: "Financial", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 51 },
  { code: "CE-052", section: "A.6", prompt: "Is the client experiencing severe liquidity or working capital strain?", category: "Financial", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 52 },
  { code: "CE-053", section: "A.6", prompt: "Are there significant debt defaults or covenant breaches?", category: "Financial", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 53 },
  { code: "CE-054", section: "A.6", prompt: "Is the revenue model transparent and sustainable?", category: "Financial", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 54 },
  { code: "CE-055", section: "A.6", prompt: "Are there major contingent liabilities or unrecorded exposures?", category: "Financial", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 55 },
  { code: "CE-060", section: "A.7", prompt: "Does the firm possess required industry expertise and competencies?", category: "Complexity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 60 },
  { code: "CE-061", section: "A.7", prompt: "Are specialist skills required (valuation, IT, tax, actuarial)?", category: "Complexity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: null, escalatesOnChange: false, sortOrder: 61 },
  { code: "CE-062", section: "A.7", prompt: "Are adequate staffing resources available for the required timetable?", category: "Complexity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 62 },
  { code: "CE-063", section: "A.7", prompt: "Is an Engagement Quality Reviewer (EQR) required by policy/regulation?", category: "Complexity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: null, escalatesOnChange: false, sortOrder: 63 },
  { code: "CE-064", section: "A.7", prompt: "Are group audit requirements or component auditor communications involved?", category: "Complexity", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: null, escalatesOnChange: false, sortOrder: 64 },
  { code: "CE-070", section: "A.8", prompt: "Have all partner and team personal financial independence confirmations been received?", category: "Independence", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 70 },
  { code: "CE-071", section: "A.8", prompt: "Are there prohibited non-audit services provided or proposed?", category: "Independence", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 71 },
  { code: "CE-072", section: "A.8", prompt: "Are there close business, family, or employment relationships with client key personnel?", category: "Independence", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 72 },
  { code: "CE-073", section: "A.8", prompt: "Are fee dependency limits respected under firm independence thresholds?", category: "Independence", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 73 },
  { code: "CE-074", section: "A.8", prompt: "Are there existing disputes, litigation, or unpaid overdue fees from past services?", category: "Independence", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 74 },
  { code: "CE-075", section: "A.8", prompt: "Are contingent fee arrangements strictly absent for assurance services?", category: "Independence", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 75 },
  { code: "CE-076", section: "A.8", prompt: "Has partner rotation policy been reviewed and confirmed compliant?", category: "Independence", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 76 },
  { code: "CE-080", section: "A.9", prompt: "Is the proposed engagement fee commercially viable and reflective of scope?", category: "Commercial", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 80 },
  { code: "CE-081", section: "A.9", prompt: "Are payment terms agreed and credit risk acceptable?", category: "Commercial", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 81 },
  { code: "CE-082", section: "A.9", prompt: "Is the reporting deadline realistic without compromising quality?", category: "Commercial", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 82 },
  { code: "CE-083", section: "A.9", prompt: "Are client accounting records expected to be in an auditable condition?", category: "Commercial", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 83 },
  { code: "CE-084", section: "A.9", prompt: "Is engagement letter terms acceptance formal and documented?", category: "Commercial", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 84 },
  { code: "CE-090", section: "A.10", prompt: "Are data privacy and cross-border data transfer restrictions identified?", category: "Cyber", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 90 },
  { code: "CE-091", section: "A.10", prompt: "Can client data be securely ingested and retained in the firm's repository boundary?", category: "Cyber", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 91 },
  { code: "CE-092", section: "A.10", prompt: "Are there special client security or confidentiality requirements?", category: "Cyber", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: null, escalatesOnChange: false, sortOrder: 92 },
  { code: "CE-093", section: "A.10", prompt: "Is client IT environment sufficiently stable for remote/electronic PBC requests?", category: "Cyber", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 93 },
  { code: "CE-094", section: "A.10", prompt: "Are there known recent material cybersecurity breaches at the client?", category: "Cyber", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 94 },
  { code: "CE-095", section: "A.10", prompt: "Are third-party service organizations or cloud systems SOC reports required?", category: "Cyber", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: null, escalatesOnChange: false, sortOrder: 95 },
  { code: "CE-096", section: "A.10", prompt: "Does the client permit secure staging outside local premises?", category: "Cyber", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 96 },
  { code: "CE-097", section: "A.10", prompt: "Have appropriate confidentiality non-disclosure terms been agreed?", category: "Cyber", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 97 },
];

const rv: Row[] = [
  { code: "RV-001", section: "B.1", prompt: "Any change in legal name or registration?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 1 },
  { code: "RV-002", section: "B.1", prompt: "Any ownership/UBO change?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 2 },
  { code: "RV-003", section: "B.1", prompt: "Any new director/key manager?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: true, sortOrder: 3 },
  { code: "RV-004", section: "B.1", prompt: "Any new country of operation?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 4 },
  { code: "RV-005", section: "B.1", prompt: "Any major change in business model?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 5 },
  { code: "RV-006", section: "B.1", prompt: "Any acquisition/disposal/restructuring?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 6 },
  { code: "RV-007", section: "B.1", prompt: "Any new financing or debt covenant concern?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: true, sortOrder: 7 },
  { code: "RV-008", section: "B.1", prompt: "Any new significant related parties?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 8 },
  { code: "RV-009", section: "B.1", prompt: "Any major litigation/regulatory investigation?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: true, sortOrder: 9 },
  { code: "RV-010", section: "B.1", prompt: "Any change in reporting framework?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 10 },
  { code: "RV-011", section: "B.1", prompt: "Any change in accounting software/data environment?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 11 },
  { code: "RV-012", section: "B.1", prompt: "Were last year's records delivered late/incomplete?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 12 },
  { code: "RV-013", section: "B.1", prompt: "Were there repeated unsupported balances?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 13 },
  { code: "RV-014", section: "B.1", prompt: "Were there significant proposed adjustments?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 14 },
  { code: "RV-015", section: "B.1", prompt: "Did management refuse material adjustments?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 15 },
  { code: "RV-016", section: "B.1", prompt: "Were significant deficiencies reported?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 16 },
  { code: "RV-017", section: "B.1", prompt: "Was last year's report modified?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 17 },
  { code: "RV-018", section: "B.1", prompt: "Was there a scope limitation?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 18 },
  { code: "RV-019", section: "B.1", prompt: "Were representations difficult to obtain?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 19 },
  { code: "RV-020", section: "B.1", prompt: "Any suspected/confirmed fraud or illegal act concerns?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: true, sortOrder: 20 },
  { code: "RV-021", section: "B.1", prompt: "Any complaints/allegations involving the engagement?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 21 },
  { code: "RV-022", section: "B.1", prompt: "Are fees significantly overdue?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 22 },
  { code: "RV-023", section: "B.1", prompt: "Can the firm remain independent?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 23 },
  { code: "RV-024", section: "B.1", prompt: "Does the firm still have competent resources?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 24 },
  { code: "RV-025", section: "B.1", prompt: "Are deadlines achievable?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 25 },
  { code: "RV-026", section: "B.1", prompt: "Have prior acceptance conditions been satisfied?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 26 },
  { code: "RV-027", section: "B.1", prompt: "Has client risk rating increased?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: "YES", escalatesOnChange: false, sortOrder: 27 },
  { code: "RV-028", section: "B.1", prompt: "Should engagement scope/fee change?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: null, escalatesOnChange: false, sortOrder: 28 },
  { code: "RV-029", section: "B.1", prompt: "Is a new engagement letter required by policy/change?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: false, adverseAnswer: null, escalatesOnChange: false, sortOrder: 29 },
  { code: "RV-030", section: "B.1", prompt: "Should the relationship continue?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 40 },
  { code: "RV-031", section: "B.1", prompt: "Any legal notice, claim or demand received since the last acceptance?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "YES", escalatesOnChange: true, sortOrder: 31 },
  { code: "RV-032", section: "B.1", prompt: "Are all prior-year professional fees settled?", category: "Continuance", answerType: "BOOLEAN", requiresEvidence: true, adverseAnswer: "NO", escalatesOnChange: false, sortOrder: 32 },
];

const bankOf = (bank: AcceptanceBank, rows: Row[]): readonly AcceptanceQuestion[] =>
  Object.freeze(rows.map(row => Object.freeze({ ...row, bank, templateVersion: acceptanceTemplates[bank].version }))
    .sort((a, b) => a.sortOrder - b.sortOrder));

export const acceptanceQuestionBanks: Readonly<Record<AcceptanceBank, readonly AcceptanceQuestion[]>> = Object.freeze({
  CE: bankOf('CE', ce),
  RV: bankOf('RV', rv),
});
