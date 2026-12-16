import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';
import { acceptanceQuestionBanks, acceptanceTemplates } from '../src/modules/commercial/acceptance-questions.js';
import {
  answerFor, answerMap, bankFor, evaluate, hasOnlyPendingQuestionPolicyBlockers, isAdverse, normalizeBoolean, parseRuleDocument, ruleSetCovers, showDecimal, summarize,
  type ChecklistAnswer, type ChecklistClearance, type ChecklistItem,
} from '../src/modules/commercial/acceptance-rules.js';
import { Decimal6 } from '../src/platform/decimal6.js';
import { assertQuestionnaireDomainContract } from './acceptance-dotnet-contract.js';

const ce = acceptanceQuestionBanks.CE;
const rv = acceptanceQuestionBanks.RV;
const at = new Date('2026-12-01T10:00:00Z');
const later = new Date('2026-12-02T10:00:00Z');
const earlier = new Date('2026-11-30T10:00:00Z');

function answer(code: string, value: string | null, evidence: string | null = 'DOC-1', state: ChecklistAnswer['state'] = 'ANSWERED'): ChecklistAnswer {
  return { bank: code.startsWith('RV') ? 'RV' : 'CE', code, answer: value, evidenceReference: evidence, answeredAt: at, revision: 1, state, applicabilityReason: null };
}
/** Every question answered favourably (the non-adverse answer) with evidence. */
function favourable(bank: typeof ce): ChecklistAnswer[] {
  return bank.map(q => answer(q.code, q.answerType === 'BOOLEAN' ? (q.adverseAnswer === 'YES' ? 'No' : 'Yes') : 'Noted'));
}
const attachment = { id: 'doc', revision: '1', action: 'ATTACHED', fileName: 'proof.pdf',
  contentSha256: 'a'.repeat(64), byteCount: 100, createdAt: at, skipReason: null };
const attached = new Map([...ce, ...rv].map(q => [q.code, attachment]));
function items(bank: typeof ce, answers: readonly ChecklistAnswer[]): ChecklistItem[] {
  const map = answerMap(answers);
  return bank.map(q => { const a = answerFor(map, q); return { question: q, attachment: a ? attachment : null, answer: a, priorAnswer: null, adverse: isAdverse(q, a), answeredBy: null }; });
}
function rules(bank: typeof ce, bands = [['0', '10', 'RED'], ['10.5', '50', 'AMBER'], ['50.5', '1000', 'GREEN']]) {
  return parseRuleDocument({
    schemaVersion: 1,
    questions: bank.map(q => ({ questionCode: q.code, yes: q.adverseAnswer === 'YES' ? 0 : 1.5, no: q.adverseAnswer === 'YES' ? 1.5 : 0, notApplicable: '0.5', answered: 1 })),
    bands: bands.map(([minimum, maximum, status]) => ({ minimum, maximum, status })),
  })!;
}

describe('client acceptance question banks', () => {
  it('matches both pinned .NET seed contracts question by question', () => {
    for (const bank of ['CE', 'RV'] as const) {
      assertQuestionnaireDomainContract(bank, acceptanceQuestionBanks[bank], acceptanceTemplates[bank]);
    }
  });

  it('carries the source banks: 62 onboarding questions and 32 continuance questions', () => {
    expect(ce.length).toBe(62);
    expect(rv.length).toBe(32);
    expect(acceptanceTemplates.CE.version).toBe('1.1');
    expect(acceptanceTemplates.RV.version).toBe('1.2');
    expect(new Set(ce.map(q => q.code)).size).toBe(62);
    expect(rv.filter(q => q.escalatesOnChange).map(q => q.code)).toEqual(['RV-003', 'RV-007', 'RV-009', 'RV-020', 'RV-031']);
    expect(Object.isFrozen(ce)).toBe(true);
  });
});

describe('client acceptance rules', () => {
  it('picks the bank from the path and normalizes boolean spellings', () => {
    expect(bankFor('NEW_CLIENT')).toBe('CE');
    expect(bankFor('CONTINUANCE')).toBe('RV');
    expect(normalizeBoolean(' y ')).toBe('Yes');
    expect(normalizeBoolean('FALSE')).toBe('No');
    expect(normalizeBoolean('maybe')).toBeNull();
    expect(normalizeBoolean(null)).toBeNull();
  });

  it('treats only an answered adverse spelling as adverse', () => {
    const kyc = ce.find(q => q.code === 'CE-030')!;
    expect(isAdverse(kyc, answer('CE-030', ' no '))).toBe(true);
    expect(isAdverse(kyc, answer('CE-030', 'Yes'))).toBe(false);
    expect(isAdverse(kyc, answer('CE-030', null, null, 'NOT_APPLICABLE'))).toBe(false);
    expect(isAdverse(kyc, null)).toBe(false);
  });

  it('blocks progression on missing evidence for unanswered, not-applicable and evidence-less answers', () => {
    const answers = answerMap([answer('CE-001', 'Yes', null), answer('CE-002', null, null, 'NOT_APPLICABLE')]);
    const blockers = evaluate(ce, answers, []);
    expect(blockers).toContainEqual({ kind: 'evidence-missing', message: 'CE-001 needs its required supporting document before progression.', questionCode: 'CE-001' });
    expect(blockers).toContainEqual({ kind: 'evidence-missing', message: 'CE-002 needs its required supporting document before progression.', questionCode: 'CE-002' });
    expect(blockers).toContainEqual({ kind: 'evidence-missing', message: 'CE-003 needs its required supporting document before progression.', questionCode: 'CE-003' });
    expect(evaluate([], answers, [])).toEqual([{ kind: 'no-questions', message: 'No question bank is loaded for this acceptance path.', questionCode: null }]);
  });

  it('forces Red on mandatory adverse answers and blocks pending workbook policies', () => {
    const negative = favourable(ce).map(a => a.code === 'CE-001' ? answer('CE-001', 'No') : a);
    expect(summarize(ce, items(ce, negative), [], null, null).status).toBe('RED');
    expect(evaluate(rv, answerMap(favourable(rv)), [], attached).map(b => b.kind)).toEqual(['question-policy-pending']);
    expect(isAdverse(ce.find(q => q.code === 'CE-093')!, answer('CE-093', 'No'))).toBe(false);
    expect(evaluate(ce, answerMap(favourable(ce)), [])).toHaveLength(21);
  });

  it('reserves a pending workbook policy for the Partner without overriding any other blocker or Red', () => {
    const answers = favourable(rv);
    const pending = evaluate(rv, answerMap(answers), [], attached);
    expect(hasOnlyPendingQuestionPolicyBlockers(pending)).toBe(true);
    expect(hasOnlyPendingQuestionPolicyBlockers([])).toBe(false);
    expect(hasOnlyPendingQuestionPolicyBlockers(evaluate(rv, answerMap(answers), []))).toBe(false);
    expect(hasOnlyPendingQuestionPolicyBlockers(evaluate(rv, answerMap(answers), [
      { area: 'AML', status: 'PENDING', evidenceReference: null, clearedAt: null },
    ], attached))).toBe(false);
    const green = rules(rv, [['0', '1', 'RED'], ['2', '3', 'AMBER'], ['4', '1000', 'GREEN']]);
    const summary = summarize(rv, items(rv, answers), [], green, '1');
    expect(summary.score).not.toBeNull();
    expect(summary.status).toBe('AMBER');
    expect(summary.reasons.join(' ')).toContain('RV-016 still needs a firm questionnaire-policy decision');
    const red = answers.map(a => a.code === 'RV-023' ? answer(a.code, 'No') : a);
    expect(summarize(rv, items(rv, red), pending, green, '1').status).toBe('RED');
  });

  it('needs a cleared review of the area, with evidence, recorded at or after an adverse answer', () => {
    const answers = answerMap([...favourable(ce).filter(a => a.code !== 'CE-031'), answer('CE-031', 'Yes')]);
    const uncleared = { kind: 'adverse-uncleared', message: 'CE-031 is an adverse answer; a cleared AML review with evidence, recorded after the answer, is required.', questionCode: 'CE-031' };
    expect(evaluate(ce, answers, [], attached)).toEqual([uncleared]);
    const stale: ChecklistClearance = { area: 'aml', status: 'CLEARED', evidenceReference: 'MEMO-1', clearedAt: earlier };
    expect(evaluate(ce, answers, [stale], attached)).toEqual([uncleared]);
    const noEvidence: ChecklistClearance = { area: 'AML', status: 'CLEARED', evidenceReference: ' ', clearedAt: later };
    expect(evaluate(ce, answers, [noEvidence], attached)).toEqual([uncleared]);
    expect(evaluate(ce, answers, [{ area: 'aml', status: 'CLEARED', evidenceReference: 'MEMO-1', clearedAt: at }], attached)).toEqual([]);
    expect(evaluate(ce, answers, [{ area: 'Independence', status: 'HOLD', evidenceReference: null, clearedAt: null }], attached))
      .toContainEqual({ kind: 'clearance-open', message: 'The Independence specialist review is HOLD.', questionCode: null });
  });

  it('words an escalating continuance change as a change', () => {
    const answers = answerMap([...favourable(rv).filter(a => a.code !== 'RV-020'), answer('RV-020', 'Yes')]);
    expect(evaluate(rv, answers, [], attached).filter(b => b.kind !== 'question-policy-pending')).toEqual([{
      kind: 'adverse-uncleared', message: 'RV-020 reports a change that needs a cleared Continuance review with evidence.', questionCode: 'RV-020',
    }]);
  });

  it('stays Amber with no score when no approved rule set covers the bank', () => {
    const summary = summarize(ce, items(ce, favourable(ce)), [], null, null);
    expect(summary.status).toBe('AMBER');
    expect(summary.score).toBeNull();
    expect(summary.reasons).toEqual(['No approved scoring rule set covers this questionnaire version; no score was calculated and Partner review is required.']);
    expect(summarize(ce, items(ce, favourable(ce)), [], rules(rv), '1').score).toBeNull();
  });

  it('scores exactly against the approved bands and reaches Green only when complete', () => {
    const document = rules(ce);
    const summary = summarize(ce, items(ce, favourable(ce)), [], document, '3', '00000000-0000-4000-8000-000000000001');
    expect(summary.status).toBe('GREEN');
    expect(summary.score!.toString()).toBe(Decimal6.from('90').toString());
    expect(summary.reasons).toContain('CE-001 contributed 1.5 under the approved rule for its Yes response.');
    expect(summary.reasons.at(-1)).toBe('Score 90 falls within the firm-approved GREEN band (50.5 to 1000).');
    expect(summary.ruleSetRevisionId).toBe('00000000-0000-4000-8000-000000000001');

    const partial = favourable(ce).slice(1);
    const incomplete = summarize(ce, items(ce, partial), evaluate(ce, answerMap(partial), []), document, '3');
    expect(incomplete.status).toBe('AMBER');
    expect(incomplete.unansweredQuestions).toEqual(['CE-001']);
    expect(incomplete.missingEvidence).toEqual(['CE-001']);
    expect(incomplete.reasons).toContain('Incomplete answers or unresolved mandatory evidence and specialist checks prevent Green progression.');
    expect(incomplete.reasons).toContain('1 question(s) are unanswered; unanswered items did not contribute favorable points.');
    expect(incomplete.reasons.at(-1)).toBe('Partner decision is required before progression.');
  });

  it('reports a score outside every band for Partner review and lists adverse risks', () => {
    const adverse = favourable(ce).map(a => (a.code === 'CE-031' ? answer('CE-031', 'Yes') : a));
    const document = rules(ce, [['0', '1', 'RED'], ['2', '3', 'AMBER'], ['4', '5', 'GREEN']]);
    const summary = summarize(ce, items(ce, adverse), evaluate(ce, answerMap(adverse), []), document, '3');
    expect(summary.status).toBe('AMBER');
    expect(summary.reasons).toContain('The score 88.5 is outside the approved score bands; Partner review is required.');
    expect(summary.reasons).toContain('1 adverse-answer or specialist-clearance item(s) remain unresolved.');
    expect(summary.reasons).not.toContain('Partner decision is required before progression.');
    expect(summary.risks).toEqual(['CE-031: Are any owners/controllers/directors PEPs or close associates?']);
  });

  it('refuses rule sets that do not cover every question or have overlapping bands', () => {
    expect(ruleSetCovers(ce, rules(ce))).toBe(true);
    expect(ruleSetCovers(ce, { ...rules(ce), schemaVersion: 2 })).toBe(false);
    expect(ruleSetCovers(ce, { ...rules(ce), questions: rules(ce).questions.slice(1) })).toBe(false);
    expect(ruleSetCovers(ce, rules(ce, [['0', '10', 'RED'], ['10', '50', 'AMBER'], ['50.5', '100', 'GREEN']]))).toBe(false);
    expect(ruleSetCovers(ce, rules(ce, [['0', '10', 'RED'], ['11', '50', 'AMBER'], ['51', '100', 'AMBER']]))).toBe(false);
    const doubled = rules(ce);
    expect(ruleSetCovers(ce, { ...doubled, questions: [...doubled.questions.slice(1), { ...doubled.questions[1]!, questionCode: 'ce-002' }] })).toBe(false);
  });

  it('parses only well-formed rule documents, accepting the source PascalCase names', () => {
    expect(parseRuleDocument(null)).toBeNull();
    expect(parseRuleDocument({ schemaVersion: 1, questions: [{ questionCode: 'CE-001', yes: 'x', no: 0, notApplicable: 0, answered: 0 }], bands: [] })).toBeNull();
    const parsed = parseRuleDocument({ SchemaVersion: 1, Questions: [{ QuestionCode: 'CE-001', Yes: 2.25, No: '0', NotApplicable: 0, Answered: 1 }], Bands: [] });
    expect(parsed?.questions[0]?.yes.toString()).toBe('2.250000');
    expect(showDecimal(Decimal6.from('-2.500000'))).toBe('-2.5');
    expect(showDecimal(Decimal6.from('7'))).toBe('7');
  });
});

describe('2026-12-15 workbook policy and independent approval gates', () => {
  it('matches every question ID, exact prompt and three selected columns on tabs 71 and 72', () => {
    // SHA-256 over JSON.stringify([C, D, F, G]) per ID from the read-only policy workbook.
    const expected: Record<string, string> = JSON.parse(readFileSync(new URL('./acceptance-workbook.json', import.meta.url), 'utf8'));
    expect(ce).toHaveLength(62);
    expect(rv).toHaveLength(32);
    expect([...ce, ...rv].map(q => q.code).sort()).toEqual(Object.keys(expected).sort());
    for (const q of [...ce, ...rv]) {
      const fields = [q.prompt, q.questionRequirement === 'PENDING_DECISION' ? 'Pending decision' : 'Required',
        { NONE: 'No attachment needed', OPTIONAL: 'Attachment optional', REQUIRED: 'Attachment required' }[q.attachmentRequirement],
        { MANDATORY_FAVORABLE_RED: 'Mandatory favorable answer (Red)',
          OPTIONAL_NO_IMPACT: 'Optional favorable answer (No impact)',
          PARTNER_REVIEW_IF_UNFAVORABLE_AMBER: 'Partner review if unfavorable (Amber)' }[q.answerRiskTreatment]];
      expect(createHash('sha256').update(JSON.stringify(fields)).digest('hex'), q.code).toBe(expected[q.code]);
      expect(q.requiresEvidence).toBe(q.attachmentRequirement === 'REQUIRED');
    }
  });

  it('keeps the approved score separate from polarity, specialist clearance and missing evidence', () => {
    const outcome = (code: string, value: string) => {
      const responses = favourable(ce).map(a => a.code === code ? answer(code, value) : a);
      const checks = ce.map(q => ({ area: q.category, status: 'CLEARED', evidenceReference: 'Synthetic', clearedAt: later }));
      const blockers = evaluate(ce, answerMap(responses), checks, attached);
      expect(blockers).toEqual([]);
      return summarize(ce, items(ce, responses), blockers, rules(ce), 'approved-fixture');
    };
    expect(outcome('CE-001', 'No').status).toBe('RED');
    expect(outcome('CE-001', 'Yes').status).toBe('GREEN');
    expect(outcome('CE-071', 'Yes').status).toBe('RED');
    expect(outcome('CE-071', 'No').status).toBe('GREEN');
    expect(outcome('CE-005', 'No').status).toBe('AMBER');
    expect(outcome('CE-005', 'Yes').status).toBe('GREEN');
    expect(outcome('CE-093', 'No').status).toBe('GREEN');
    expect(outcome('CE-093', 'Yes').score?.toFixed()).toBe(outcome('CE-093', 'No').score?.toFixed());
    const deferred = items(ce, favourable(ce)).map(item => ({ ...item,
      attachment: item.question.code === 'CE-001' ? { ...attachment, action: 'SKIPPED', skipReason: 'Later' }
        : item.question.requiresEvidence ? attachment : null }));
    const result = summarize(ce, deferred, [], rules(ce), 'approved-fixture');
    expect(result.missingEvidence).toEqual(['CE-001']);
    expect(result.status).toEqual('AMBER');
  });
});
