import { Decimal6 } from '../../platform/decimal6.js';
import type { StatementLine } from './statement-layout.js';

type Note = { noteCode: string; faceDestinationCode: string; amount: string; currency: string; evidenceReference: string };
type Disclosure = { code: string; response: string; notApplicable: boolean; rationale?: string | null };
export type NotePeriod = { currency: string; notes: readonly Note[]; disclosures?: readonly Disclosure[] };
const normal = (text: string) => text.trim().toUpperCase();
function valid(text: string, limit: number) {
  return text.length <= limit && !/\p{Cc}/u.test(text.replace(/[\r\n\t]/g, ''));
}

function index(period: NotePeriod, leaves: ReadonlyMap<string, StatementLine>, balances: ReadonlyMap<string, Decimal6>) {
  const disclosures = new Map<string, Disclosure>();
  const pointers = new Map<string, Map<string, Note>>();
  if (period.notes.length > 500 || (period.disclosures?.length ?? 0) > 100) throw new Error('NOTE_BOUNDS');
  for (const d of period.disclosures ?? []) {
    const code = normal(d.code);
    if (!code || !valid(d.code, 100)) throw new Error('NOTE_LOGICAL_ID');
    if (disclosures.has(code)) throw new Error('DISCLOSURE_CODE_UNIQUE');
    if (!valid(d.response, 4000) || !valid(d.rationale ?? '', 2000) ||
        !(d.notApplicable ? d.rationale : d.response)?.trim()) throw new Error('DISCLOSURE_CONTENT_BOUNDS');
    disclosures.set(code, d);
  }
  for (const note of period.notes) {
    const destination = normal(note.faceDestinationCode), code = normal(note.noteCode);
    if (!code || !valid(note.noteCode, 100)) throw new Error('NOTE_LOGICAL_ID');
    if (!destination || !valid(note.faceDestinationCode, 100) || !/^[A-Za-z]{3}$/.test(note.currency) ||
        !note.evidenceReference.trim() || !valid(note.evidenceReference, 2000)) throw new Error('NOTE_LINE_CONTENT');
    if (normal(note.currency) !== period.currency) throw new Error('NOTE_CURRENCY');
    if (disclosures.get(code)?.notApplicable) throw new Error('DISCLOSURE_APPLICABILITY_CONFLICT');
    if (!leaves.has(destination)) throw new Error('NOTE_REFERENCE');
    const group = pointers.get(destination) ?? new Map<string, Note>();
    if (group.has(code)) throw new Error('NOTE_POINTER_UNIQUE');
    pointers.set(destination, group.set(code, note));
  }
  for (const [key, group] of pointers) {
    const total = Decimal6.sum([...group.values()].map(note => Decimal6.fromInput(note.amount)));
    if (!total.abs().equals((balances.get(key) ?? Decimal6.zero()).abs())) throw new Error('NOTE_CROSS_CAST');
  }
  return { disclosures, pointers };
}

function disclosure(d?: Disclosure) {
  if (!d) return { state: 'NOT_SUPPLIED', text: null, rationale: null };
  return d.notApplicable
    ? { state: 'PREPARER_MARKED_NOT_APPLICABLE_UNREVIEWED', text: null, rationale: d.rationale }
    : { state: 'PREPARER_SUPPLIED_UNREVIEWED', text: d.response, rationale: null };
}

type Input = NotePeriod & { amounts: ReadonlyMap<string, Decimal6> };
export function statementNotes(leaves: ReadonlyMap<string, StatementLine>, current: Input, prior?: Input) {
  if (prior && prior.currency !== current.currency) throw new Error('NOTE_CURRENCY');
  const now = index(current, leaves, current.amounts);
  const then = prior && index(prior, leaves, prior.amounts);
  const destinations = new Map<string, string[]>();
  const references = new Map<string, string>();
  const numbers = new Map<string, number>();
  // Leaves arrive in financial position, profit or loss, then OCI order.
  for (const key of leaves.keys()) {
    const codes = new Set([...(now.pointers.get(key)?.keys() ?? []), ...(then?.pointers.get(key)?.keys() ?? [])]);
    if (!codes.size) continue;
    for (const code of [...codes].sort()) {
      if (!numbers.has(code)) numbers.set(code, numbers.size + 1);
      const keys = destinations.get(code) ?? [];
      keys.push(key);
      destinations.set(code, keys);
    }
    references.set(key, [...codes].map(code => numbers.get(code)!).sort((a, b) => a - b).join(', '));
  }
  for (const code of [...now.disclosures.keys(), ...(then?.disclosures.keys() ?? [])].sort())
    if (!numbers.has(code)) numbers.set(code, numbers.size + 1);
  const notes = [...numbers].map(([code, number]) => ({
    code, number, current: disclosure(now.disclosures.get(code)), comparative: disclosure(then?.disclosures.get(code)),
    amounts: (destinations.get(code) ?? []).map(key => {
      const line = leaves.get(key)!;
      const left = now.pointers.get(key)?.get(code), right = then?.pointers.get(key)?.get(code);
      return { faceDestinationCode: key, label: line.label, statementSection: line.section, currency: current.currency,
        current: left ? Decimal6.fromInput(left.amount).toTrimmed() : null,
        comparative: right ? Decimal6.fromInput(right.amount).toTrimmed() : null,
        currentEvidenceReference: left?.evidenceReference ?? '', comparativeEvidenceReference: right?.evidenceReference ?? '' };
    }),
  }));
  return { notes, references };
}
