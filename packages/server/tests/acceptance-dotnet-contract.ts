import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AcceptanceBank, AcceptanceQuestion } from '../src/modules/commercial/acceptance-questions.js';

type Baseline = Readonly<Record<AcceptanceBank, {
  readonly version: string;
  readonly name: string;
  readonly rows: Readonly<Record<string, readonly [string, string]>>;
}>>;

const { banks } = JSON.parse(readFileSync(new URL('./acceptance-dotnet-baseline.json', import.meta.url), 'utf8')) as { banks: Baseline };
const digest = (values: readonly unknown[]) => createHash('sha256').update(JSON.stringify(values), 'utf8').digest('hex');

type ContractQuestion = Omit<AcceptanceQuestion, 'bank' | 'sortOrder' | 'adverseAnswer'>;

/** Compare the public projection in response order without computing expected values from the target bank. */
export function assertQuestionnaireHttpContract(bank: AcceptanceBank, questions: readonly ContractQuestion[]): void {
  const rows = Object.entries(banks[bank].rows);
  assert.deepEqual(questions.map(q => q.code), rows.map(([code]) => code), `${bank} question identities and order`);
  for (const [index, q] of questions.entries()) {
    assert.equal(digest([
      q.code, q.section, q.prompt, q.category, q.answerType, q.questionRequirement, q.attachmentRequirement,
      q.answerRiskTreatment, q.templateVersion, q.requiresEvidence, q.escalatesOnChange,
    ]), rows[index]![1][0], `${q.code} question content or HTTP policy drifted from the pinned .NET seed`);
  }
}

/** Independently check the metadata and semantics that must not be exposed as raw decisions by the API. */
export function assertQuestionnaireDomainContract(
  bank: AcceptanceBank, questions: readonly AcceptanceQuestion[], template: Readonly<{version: string; name: string}>,
): void {
  assert.equal(template.version, banks[bank].version, `${bank} version`);
  assert.equal(template.name, banks[bank].name, `${bank} name`);
  assertQuestionnaireHttpContract(bank, questions);
  for (const q of questions) {
    assert.equal(q.bank, bank, `${q.code} bank`);
    assert.equal(digest([q.sortOrder, q.adverseAnswer]), banks[bank].rows[q.code]![1],
      `${q.code} sort order or adverse-answer polarity drifted from the pinned .NET seed`);
  }
}
