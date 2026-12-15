import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';

const text = (limit: number) => z.string().trim().min(1).max(limit).refine(s => !s.includes('\0'));
const code = text(60).toUpperCase().pipe(z.string().max(60));
const codes = z.array(code).max(500).nullish().transform(items => items?.length ? items : null);
const line = z.object({
  lineCode: code, label: text(300),
  kind: text(40).toUpperCase().pipe(z.enum(['HEADING', 'MAPPED_TAXONOMY_BALANCE', 'SUM_CHILD_LINES', 'TOTAL_REFERENCED_LINES', 'RATIO'])),
  section: text(40).toUpperCase().pipe(z.enum(['FINANCIAL_POSITION', 'PROFIT_OR_LOSS', 'OCI', 'CHANGES_IN_EQUITY', 'CASH_FLOWS', 'NOTES'])),
  order: z.int32(), displaySign: text(20).toUpperCase().pipe(z.enum(['SIGNED', 'INVERTED', 'ABSOLUTE'])).default('SIGNED'),
  taxonomyNodeCode: text(100).nullish().transform(x => x ?? null),
  childLineCodes: codes, referencedLineCodes: codes,
  operations: z.array(text(20).toUpperCase()).max(500).nullish().transform(items => items?.length ? items : null),
  zeroDenominatorYieldsZero: z.boolean().default(false),
  denominatorLineCode: code.nullish().transform(x => x ?? null), isSubtotal: z.boolean().default(false),
});
export const layoutLines = z.array(line).min(1).max(500).transform(items => items.sort((a, b) =>
  a.section === b.section ? a.order - b.order : a.section < b.section ? -1 : 1));
export type StatementLine = z.output<typeof line>;
type Issue = { lineCode: string; code: string; message: string };

// A reviewer must see label, subtotal and zero handling changes, even if the numeric edges are unchanged.
// Parse again after JSONB storage so the digest is independent of object key ordering.
export function layoutHash(lines: readonly StatementLine[]) {
  return createHash('sha256').update(JSON.stringify(layoutLines.parse(lines))).digest('hex');
}

export function presentationReady(lines: readonly StatementLine[]) {
  return lines.every(l => l.kind !== 'RATIO' && ['FINANCIAL_POSITION', 'PROFIT_OR_LOSS', 'OCI'].includes(l.section));
}

function dependencies(l: StatementLine) {
  if (l.kind === 'SUM_CHILD_LINES') return l.childLineCodes ?? [];
  if (l.kind === 'TOTAL_REFERENCED_LINES') return l.referencedLineCodes ?? [];
  if (l.kind === 'RATIO') return [...l.referencedLineCodes ?? [], ...l.denominatorLineCode ? [l.denominatorLineCode] : []];
  return [];
}

export function validateLayout(lines: readonly StatementLine[]) {
  const errors: Issue[] = [];
  function issue(lineCode: string, code: string, message: string) {
    if (errors.length < 1000) errors.push({ lineCode, code, message: message.slice(0, 1000) });
  }
  const byCode = new Map(lines.map(l => [l.lineCode, l]));
  if (!lines.length) issue('', 'layout.empty', 'A layout must contain at least one line.');
  if (byCode.size !== lines.length) issue('', 'layout.duplicate-code', 'Line codes must be unique.');
  if (new Set(lines.map(l => l.section + ':' + l.order)).size !== lines.length)
    issue('', 'layout.duplicate-order', 'Line order must be unique within a section.');
  for (const l of lines) {
    const { lineCode: id, kind, referencedLineCodes: refs, operations } = l;
    if (kind === 'MAPPED_TAXONOMY_BALANCE' && !l.taxonomyNodeCode)
      issue(id, 'line.missing-taxonomy', 'A mapped balance line needs a taxonomy node code.');
    if (kind === 'SUM_CHILD_LINES') {
      if (!l.childLineCodes) issue(id, 'line.missing-children', 'A subtotal line needs at least one child line.');
      for (const child of l.childLineCodes ?? []) if (!byCode.has(child))
        issue(id, 'line.unknown-child', `Child line '${child}' does not exist in this layout.`);
    }
    if (kind === 'TOTAL_REFERENCED_LINES' || kind === 'RATIO') {
      if (!refs) issue(id, 'line.missing-references', 'A referencing line needs at least one referenced line.');
      for (const ref of refs ?? []) if (!byCode.has(ref))
        issue(id, 'line.unknown-reference', `Referenced line '${ref}' does not exist in this layout.`);
      if (kind === 'RATIO') {
        if (refs && refs.length > 1) issue(id, 'line.numerator-count', 'A ratio needs exactly one numerator.');
        if (!l.denominatorLineCode) issue(id, 'line.missing-denominator', 'A ratio line needs a denominator line.');
        else if (!byCode.has(l.denominatorLineCode))
          issue(id, 'line.unknown-denominator', `Denominator line '${l.denominatorLineCode}' does not exist in this layout.`);
      } else if (refs) {
        if (operations?.length !== refs.length)
          issue(id, 'line.operation-count', 'Every referenced line needs exactly one add/subtract operation.');
        else if (operations.some(op => op !== 'ADD' && op !== 'SUBTRACT'))
          issue(id, 'line.operation', 'Operations must be ADD or SUBTRACT.');
      }
    }
  }
  if (errors.length) return errors;
  const visiting = new Set<string>();
  const ordered: StatementLine[] = [];
  const done = new Set<string>();
  function visit(id: string): boolean {
    if (done.has(id)) return true;
    if (visiting.has(id)) return false;
    visiting.add(id);
    const entry = byCode.get(id)!;
    if (!dependencies(entry).every(visit)) return false;
    visiting.delete(id);
    done.add(id);
    ordered.push(entry);
    return true;
  }
  for (const id of byCode.keys()) if (!visit(id)) {
    issue(id, 'line.cycle', 'The layout contains a reference cycle.');
    return errors;
  }

  // Keep one bit per taxonomy node, never expand all paths through nested subtotals.
  const nodes = [...new Set(lines.flatMap(l => l.taxonomyNodeCode ? [l.taxonomyNodeCode.toUpperCase()] : []))];
  const bits = new Map(nodes.map((key, i) => [key, 1n << BigInt(i)]));
  const totals = new Map<string, { seen: bigint; repeated: bigint }>();
  for (const entry of ordered) {
    let seen = entry.kind === 'MAPPED_TAXONOMY_BALANCE' ? bits.get(entry.taxonomyNodeCode!.toUpperCase())! : 0n;
    let repeated = 0n;
    if (entry.kind !== 'RATIO') for (const ref of dependencies(entry)) {
      const child = totals.get(ref)!;
      repeated |= child.repeated | (seen & child.seen);
      seen |= child.seen;
    }
    totals.set(entry.lineCode, { seen, repeated });
  }
  for (const { lineCode } of lines) {
    const { repeated } = totals.get(lineCode)!;
    if (repeated) issue(lineCode, 'line.double-count',
      'Taxonomy balances are counted more than once: ' + nodes.filter(node => repeated & bits.get(node)!).join(', ') + '.');
  }
  return errors;
}

export function evaluateLayout(lines: readonly StatementLine[], balances: ReadonlyMap<string, Decimal6>) {
  const [error] = validateLayout(lines);
  if (error) throw new Error(error.code + ' ' + error.message);
  const byCode = new Map(lines.map(l => [l.lineCode, l]));
  const amounts = new Map<string, Decimal6>();
  function resolve(id: string): Decimal6 {
    const cached = amounts.get(id);
    if (cached) return cached;
    const l = byCode.get(id)!;
    let amount = Decimal6.zero();
    if (l.kind === 'MAPPED_TAXONOMY_BALANCE') amount = balances.get(l.taxonomyNodeCode!.toUpperCase()) ?? amount;
    else if (l.kind === 'RATIO') {
      const denominator = resolve(l.denominatorLineCode!);
      if (denominator.isZero()) {
        if (!l.zeroDenominatorYieldsZero) throw new Error(`Ratio line '${id}' has a zero denominator.`);
      } else amount = resolve(l.referencedLineCodes![0]!).divide(denominator);
    } else {
      for (const [index, ref] of dependencies(l).entries()) {
        const subtract = l.kind === 'TOTAL_REFERENCED_LINES' && l.operations![index] === 'SUBTRACT';
        amount = subtract ? amount.subtract(resolve(ref)) : amount.add(resolve(ref));
      }
    }
    amounts.set(id, amount);
    return amount;
  }
  return lines.map(l => {
    const canonical = resolve(l.lineCode);
    const display = l.displaySign === 'ABSOLUTE' ? canonical.abs() : l.displaySign === 'INVERTED' ? canonical.negate() : canonical;
    return { lineCode: l.lineCode, canonical: canonical.toFixed(), display: display.toFixed() };
  });
}
