import { Decimal6 } from '../../platform/decimal6.js';
import type { AcceptanceBank, AcceptanceQuestion } from './acceptance-questions.js';

/**
 * The source's AcceptanceRules, ported line for line (docs/parity C06, D-P9). Pure: nothing here
 * reads a database, a clock or an identity. Filling every answer is not enough: answers that need
 * evidence must carry a retained attachment, and an adverse answer (or a change in a key continuance item)
 * needs a cleared specialist review of its area recorded after that answer, with evidence.
 */
export type AcceptancePath = 'NEW_CLIENT' | 'CONTINUANCE';
export type AnswerState = 'ANSWERED' | 'UNANSWERED' | 'NOT_APPLICABLE';
export const answerStates: readonly AnswerState[] = ['ANSWERED', 'UNANSWERED', 'NOT_APPLICABLE'];

export type ChecklistAnswer = {
  readonly bank: AcceptanceBank; readonly code: string; readonly answer: string | null;
  readonly evidenceReference: string | null; readonly answeredAt: Date; readonly revision: number;
  readonly state: AnswerState; readonly applicabilityReason: string | null;
};
export type ChecklistClearance = {
  readonly area: string; readonly status: string; readonly evidenceReference: string | null; readonly clearedAt: Date | null;
};
export type AcceptanceBlocker = { readonly kind: string; readonly message: string; readonly questionCode: string | null };
export type QuestionAttachment = {
  id: string; revision: string; action: string; fileName: string | null; contentSha256: string | null;
  byteCount: number | null; skipReason: string | null; createdAt: Date;
};
export type ChecklistItem = {
  readonly attachment: QuestionAttachment | null;
  readonly question: AcceptanceQuestion; readonly answer: ChecklistAnswer | null; readonly priorAnswer: ChecklistAnswer | null;
  readonly adverse: boolean; readonly answeredBy: string | null; answeredByUserId?: string | null;
};

export type QuestionScoreRule = {
  readonly questionCode: string; readonly yes: Decimal6; readonly no: Decimal6; readonly notApplicable: Decimal6; readonly answered: Decimal6;
};
export type ScoreBand = { readonly minimum: Decimal6; readonly maximum: Decimal6; readonly status: string };
export type ScoringRuleDocument = { readonly schemaVersion: number; readonly questions: readonly QuestionScoreRule[]; readonly bands: readonly ScoreBand[] };

export type EvaluationSummary = {
  readonly status: 'RED' | 'AMBER' | 'GREEN'; readonly score: Decimal6 | null; readonly ruleSetVersion: string | null;
  readonly ruleSetRevisionId: string | null; readonly reasons: readonly string[]; readonly risks: readonly string[];
  readonly unansweredQuestions: readonly string[]; readonly missingEvidence: readonly string[];
};

const blank = (value: string | null | undefined): boolean => value === null || value === undefined || value.trim() === '';
const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sameText = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();

/** A decimal as the source's string interpolation shows it, without the fixed six-place padding. */
export function showDecimal(value: Decimal6): string {
  const text = value.toString();
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

/** The bank the path answers: the full onboarding bank for a new client, the delta bank for a recurring one. */
export const bankFor = (path: AcceptancePath): AcceptanceBank => (path === 'CONTINUANCE' ? 'RV' : 'CE');

export function isAdverse(question: AcceptanceQuestion, answer: ChecklistAnswer | null): boolean {
  if (question.answerRiskTreatment === 'OPTIONAL_NO_IMPACT') return false;
  if (!answer || answer.state !== 'ANSWERED' || answer.answer === null || question.adverseAnswer === null) return false;
  return sameText(answer.answer.trim(), question.adverseAnswer);
}

/** The stored spelling of a boolean answer (Yes or No), or null for anything else. */
export function normalizeBoolean(value: string | null | undefined): 'Yes' | 'No' | null {
  switch ((value ?? '').trim().toUpperCase()) {
    case 'YES': case 'Y': case 'TRUE': return 'Yes';
    case 'NO': case 'N': case 'FALSE': return 'No';
    default: return null;
  }
}

const answerKey = (bank: string, code: string): string => `${bank}\u0000${code}`;
export function answerMap(answers: Iterable<ChecklistAnswer>): ReadonlyMap<string, ChecklistAnswer> {
  const map = new Map<string, ChecklistAnswer>();
  for (const answer of answers) map.set(answerKey(answer.bank, answer.code), answer);
  return map;
}
export const answerFor = (answers: ReadonlyMap<string, ChecklistAnswer>, question: AcceptanceQuestion): ChecklistAnswer | null =>
  answers.get(answerKey(question.bank, question.code)) ?? null;

export function evaluate(
  questions: readonly AcceptanceQuestion[],
  answers: ReadonlyMap<string, ChecklistAnswer>,
  clearances: readonly ChecklistClearance[],
  attachments: ReadonlyMap<string, QuestionAttachment> = new Map(),
): AcceptanceBlocker[] {
  if (questions.length === 0)
    return [{ kind: 'no-questions', message: 'No question bank is loaded for this acceptance path.', questionCode: null }];
  const blockers: AcceptanceBlocker[] = [];
  const add = (kind: string, message: string, questionCode: string | null = null) => blockers.push({ kind, message, questionCode });
  for (const question of [...questions].sort((a, b) => a.sortOrder - b.sortOrder)) {
    const answer = answerFor(answers, question);
    if (question.questionRequirement === 'PENDING_DECISION')
      add('question-policy-pending', `${question.code} remains in the source workbook with a pending firm decision.`, question.code);
    const attachment = attachments.get(question.code);
    if (question.requiresEvidence && attachment?.action !== 'ATTACHED')
      add('evidence-missing', attachment?.action === 'SKIPPED'
        ? `${question.code} evidence was deferred; attach the required document before progression.`
        : `${question.code} needs its required supporting document before progression.`, question.code);
    if (!answer || !isAdverse(question, answer)) continue;
    const cleared = clearances.some(c => sameText(c.area, question.category) && c.status === 'CLEARED' &&
      !blank(c.evidenceReference) && c.clearedAt !== null && c.clearedAt.getTime() >= answer.answeredAt.getTime());
    if (!cleared)
      add('adverse-uncleared', question.escalatesOnChange
        ? `${question.code} reports a change that needs a cleared ${question.category} review with evidence.`
        : `${question.code} is an adverse answer; a cleared ${question.category} review with evidence, recorded after the answer, is required.`,
      question.code);
  }
  for (const open of clearances.filter(c => c.status !== 'CLEARED'))
    add('clearance-open', `The ${open.area} specialist review is ${open.status}.`);
  return blockers;
}

// Only an authorized Partner decision may resolve this hold. Never infer readiness from an empty list.
export function hasOnlyPendingQuestionPolicyBlockers(blockers: readonly AcceptanceBlocker[]): boolean {
  return blockers.length > 0 && blockers.every(x => x.kind === 'question-policy-pending');
}

/**
 * Evaluates only against an approved firm rule revision. An absent, incomplete or non-covering rule
 * set is Amber; unanswered questions never contribute points and can never turn a score Green.
 */
export function summarize(
  questions: readonly AcceptanceQuestion[],
  items: readonly ChecklistItem[],
  blockers: readonly AcceptanceBlocker[],
  rules: ScoringRuleDocument | null,
  ruleSetVersion: string | null,
  ruleSetRevisionId: string | null = null,
): EvaluationSummary {
  const unanswered = items.filter(x => !x.answer || x.answer.state === 'UNANSWERED').map(x => x.question.code).sort(ordinal);
  const missingEvidence = items.filter(x => x.question.requiresEvidence &&
    x.attachment?.action !== 'ATTACHED').map(x => x.question.code).sort(ordinal);
  const risks = items.filter(x => x.adverse).map(x => `${x.question.code}: ${x.question.prompt}`).sort(ordinal);
  const reasons: string[] = [];
  let score: Decimal6 | null = null;
  let status: EvaluationSummary['status'] = 'AMBER';

  if (!rules || !ruleSetCovers(questions, rules)) {
    reasons.push('No approved scoring rule set covers this questionnaire version; no score was calculated and Partner review is required.');
  } else {
    const ruleByCode = new Map(rules.questions.map(rule => [rule.questionCode.toUpperCase(), rule]));
    let total = Decimal6.zero();
    for (const item of items) {
      const answer = item.answer;
      if (!answer || answer.state === 'UNANSWERED' || (answer.state === 'ANSWERED' && answer.answer === null)) continue;
      if (item.question.answerRiskTreatment === 'OPTIONAL_NO_IMPACT') {
        reasons.push(`${item.question.code} is marked optional with no evaluation impact in the reviewed questionnaire.`);
        continue;
      }
      const rule = ruleByCode.get(item.question.code.toUpperCase())!;
      const boolean = sameText(item.question.answerType, 'BOOLEAN');
      const contribution = answer.state === 'NOT_APPLICABLE' ? rule.notApplicable
        : boolean ? (sameText(answer.answer ?? '', 'Yes') ? rule.yes : rule.no) : rule.answered;
      total = total.add(contribution);
      const label = answer.state === 'NOT_APPLICABLE' ? 'not applicable' : boolean ? answer.answer ?? 'answered' : 'answered';
      reasons.push(`${item.question.code} contributed ${showDecimal(contribution)} under the approved rule for its ${label} response.`);
    }
    score = total;
    const matching = rules.bands.filter(b => total.compare(b.minimum) >= 0 && total.compare(b.maximum) <= 0);
    if (matching.length !== 1) {
      reasons.push(`The score ${showDecimal(total)} is outside the approved score bands; Partner review is required.`);
    } else {
      const band = matching[0]!;
      status = band.status as EvaluationSummary['status'];
      reasons.push(`Score ${showDecimal(total)} falls within the firm-approved ${band.status} band (${showDecimal(band.minimum)} to ${showDecimal(band.maximum)}).`);
    }
    if (status === 'GREEN' && (unanswered.length > 0 || missingEvidence.length > 0 || blockers.length > 0)) {
      status = 'AMBER';
      reasons.push('Incomplete answers or unresolved mandatory evidence and specialist checks prevent Green progression.');
    }
  }
  // Specialist clearance resolves the separate operational hold. It cannot remove Partner review
  // from the questionnaire policy or reduce the severity of a Red approved score band.
  const partner = items.filter(x => x.adverse && x.question.answerRiskTreatment === 'PARTNER_REVIEW_IF_UNFAVORABLE_AMBER');
  if (partner.length) {
    if (status === 'GREEN') status = 'AMBER';
    reasons.push(`Partner review is required for unfavorable responses to ${partner.map(x => x.question.code).sort(ordinal).join(', ')}.`);
  }
  const mandatory = items.filter(x => x.adverse && x.question.answerRiskTreatment === 'MANDATORY_FAVORABLE_RED').length;
  if (mandatory > 0) {
    status = 'RED';
    reasons.push(`${mandatory} mandatory-favorable answer(s) are unfavorable; Red stops progression under the reviewed questionnaire.`);
  }
  if (unanswered.length > 0)
    reasons.push(`${unanswered.length} question(s) are unanswered; unanswered items did not contribute favorable points.`);
  if (missingEvidence.length > 0) reasons.push(`${missingEvidence.length} required evidence reference(s) are missing.`);
  const unresolved = blockers.filter(x => x.kind === 'adverse-uncleared' || x.kind === 'clearance-open');
  if (unresolved.length > 0) reasons.push(`${unresolved.length} adverse-answer or specialist-clearance item(s) remain unresolved.`);
  const pending = questions.filter(q => q.questionRequirement === 'PENDING_DECISION').map(q => q.code).sort(ordinal);
  if (pending.length) {
    if (status !== 'RED') status = 'AMBER';
    reasons.push(pending.join(', ') + ' still needs a firm questionnaire-policy decision; an authorized Partner decision is required before progression.');
  }
  if (status === 'AMBER' && !reasons.some(x => x.includes('Partner review'))) reasons.push('Partner decision is required before progression.');
  return { status, score, ruleSetVersion, ruleSetRevisionId, reasons, risks, unansweredQuestions: unanswered, missingEvidence };
}

export function ruleSetCovers(questions: readonly AcceptanceQuestion[], rules: ScoringRuleDocument): boolean {
  if (rules.schemaVersion !== 1 || questions.length === 0 || rules.questions.length !== questions.length || rules.bands.length < 3) return false;
  const codes = new Set<string>();
  for (const rule of rules.questions) {
    const code = rule.questionCode.toUpperCase();
    if (blank(rule.questionCode) || codes.has(code)) return false;
    codes.add(code);
  }
  if (questions.some(q => !codes.has(q.code.toUpperCase()))) return false;
  const bands = [...rules.bands].sort((a, b) => a.minimum.compare(b.minimum));
  if (bands.some(b => b.minimum.compare(b.maximum) > 0 || !['RED', 'AMBER', 'GREEN'].includes(b.status)) ||
    new Set(bands.map(b => b.status)).size !== 3) return false;
  for (let i = 1; i < bands.length; i++) if (bands[i]!.minimum.compare(bands[i - 1]!.maximum) <= 0) return false;
  return true;
}

const DECIMAL_TEXT = /^-?\d{1,12}(?:\.\d{1,6})?$/;
function ruleDecimal(value: unknown): Decimal6 | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const text = String(value);
    return DECIMAL_TEXT.test(text) ? Decimal6.from(text) : null;
  }
  if (typeof value === 'string' && DECIMAL_TEXT.test(value.trim())) return Decimal6.from(value.trim());
  return null;
}
const field = (record: Record<string, unknown>, name: string): unknown => {
  const key = Object.keys(record).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : record[key];
};

/**
 * Reads a stored or submitted rule document, accepting the source's camelCase or PascalCase names.
 * Returns null for anything that is not a well-formed document; coverage is checked separately.
 */
export function parseRuleDocument(json: unknown): ScoringRuleDocument | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const root = json as Record<string, unknown>;
  const schemaVersion = field(root, 'schemaVersion');
  const questions = field(root, 'questions');
  const bands = field(root, 'bands');
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || !Array.isArray(questions) || !Array.isArray(bands)) return null;
  const rules: QuestionScoreRule[] = [];
  for (const entry of questions) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const row = entry as Record<string, unknown>;
    const questionCode = field(row, 'questionCode');
    const yes = ruleDecimal(field(row, 'yes')); const no = ruleDecimal(field(row, 'no'));
    const notApplicable = ruleDecimal(field(row, 'notApplicable')); const answered = ruleDecimal(field(row, 'answered'));
    if (typeof questionCode !== 'string' || !yes || !no || !notApplicable || !answered) return null;
    rules.push({ questionCode, yes, no, notApplicable, answered });
  }
  const bandRows: ScoreBand[] = [];
  for (const entry of bands) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const row = entry as Record<string, unknown>;
    const minimum = ruleDecimal(field(row, 'minimum')); const maximum = ruleDecimal(field(row, 'maximum'));
    const status = field(row, 'status');
    if (!minimum || !maximum || typeof status !== 'string') return null;
    bandRows.push({ minimum, maximum, status });
  }
  return { schemaVersion, questions: rules, bands: bandRows };
}
