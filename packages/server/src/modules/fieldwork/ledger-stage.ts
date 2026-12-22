import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { codeKey, LedgerRefusal, parseLedgerCsv, validateLedgerFile, type LedgerContext, type LedgerFile } from './ledger-csv.js';

type Declaration = { chunks: number; journals: number; lines: number; entity: string };
type Part = { number: number; bytes: Uint8Array; chunkDigest: string };

function bounded(value: number, max: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= max;
}

function parsePart(part: Part) {
  try { return parseLedgerCsv('part.csv', part.bytes); }
  catch (error) {
    if (error instanceof LedgerRefusal) throw new LedgerRefusal(`GL chunk ${part.number}: ${error.message}`);
    throw error;
  }
}

/** Preflight one logical ledger from complete, individually bounded CSV parts. Never publishes a partial result. */
export async function reviewLedgerStream(expected: Declaration, context: LedgerContext,
  source: AsyncIterable<Part>, signal?: AbortSignal) {
  async function* validated() {
    for await (const part of source) {
      signal?.throwIfAborted();
      const file = parsePart(part);
      if (file.entity !== expected.entity || file.chunkDigest !== part.chunkDigest)
        throw new LedgerRefusal('GL chunk entity or digest differs from the reviewed input.');
      yield { number: part.number, file, count: validateLedgerFile(file, context) };
    }
  }
  return reconcileLedgerParts(expected, validated(), signal);
}

/** Both callers validate each parsed part against the current accounting context before yielding it. */
export async function reconcileLedgerParts(expected: Omit<Declaration, 'entity'>,
  source: AsyncIterable<{ number: number; file: LedgerFile; count: number }>, signal?: AbortSignal) {
  if (!bounded(expected.chunks, 10_000) || !bounded(expected.journals, 100_000) ||
      !bounded(expected.lines, 500_000) || expected.chunks > expected.journals || expected.journals > expected.lines)
    throw new LedgerRefusal('Invalid declared GL stream counts.');
  const journals = new Set<string>(), lines = new Set<string>();
  const parts: { fileSha256: string; chunkDigest: string }[] = [];
  let debit = Decimal6.zero(), credit = Decimal6.zero(), explicitRiskMetadata = true;
  signal?.throwIfAborted();
  for await (const part of source) {
    signal?.throwIfAborted();
    if (!Number.isSafeInteger(part.number) || part.number < 0 || part.number > parts.length || part.number >= expected.chunks)
      throw new LedgerRefusal('GL chunks must be numbered consecutively from zero.');
    const { file, count } = part;
    const prior = parts[part.number];
    if (prior) {
      if (prior.fileSha256 !== file.fileSha256) throw new LedgerRefusal('GL chunk bytes changed on retry.');
      continue;
    }
    if (lines.size + count > expected.lines || journals.size + file.transactions.length > expected.journals)
      throw new LedgerRefusal('GL chunk exceeds the declared totals.');
    for (const journal of file.transactions) {
      const key = codeKey(journal.stableJournalId);
      if (journals.has(key)) throw new LedgerRefusal('Duplicate journal across GL chunks.');
      journals.add(key);
      for (const line of journal.lines) {
        const id = codeKey(line.stableLineId);
        if (lines.has(id)) throw new LedgerRefusal('Duplicate line across GL chunks.');
        lines.add(id);
        debit = debit.add(Decimal6.fromInput(line.debit));
        credit = credit.add(Decimal6.fromInput(line.credit));
      }
    }
    explicitRiskMetadata &&= file.explicitRiskMetadata;
    parts.push({ fileSha256: file.fileSha256, chunkDigest: file.chunkDigest });
  }
  signal?.throwIfAborted();
  if (parts.length !== expected.chunks || journals.size !== expected.journals || lines.size !== expected.lines)
    throw new LedgerRefusal('Incomplete GL stream.');
  const manifest = parts.map((part, index) => index + ':' + part.chunkDigest).join('\n');
  const normalizedDatasetDigest = createHash('sha256').update('gl-import.stream.v2\n' + manifest).digest('hex');
  return { parts, normalizedDatasetDigest, explicitRiskMetadata, journals: journals.size, lines: lines.size,
    debit: debit.toFixed(), credit: credit.toFixed() };
}
