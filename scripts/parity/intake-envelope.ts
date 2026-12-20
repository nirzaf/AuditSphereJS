import { arch, cpus, platform, totalmem } from 'node:os';
import { parseTrialBalance, TrialBalanceValidationError } from '../../packages/server/src/modules/fieldwork/parser.js';
import { IntakeRefusal, parseIntakeCsv } from '../../packages/server/src/modules/fieldwork/period-intake.js';
import { GL_COLUMNS, LedgerRefusal, parseLedgerCsv } from '../../packages/server/src/modules/fieldwork/ledger-csv.js';

type Profile = 'workbook' | 'period' | 'ledger';

// Single-period balanced pairs. Keep generation and UTF-8 encoding outside the timed section.
export function intakeSample(profile: Profile, rows: number) {
  if (!Number.isSafeInteger(rows) || rows < 2 || rows % 2 || rows > 250_000) throw new RangeError('Invalid sample size');
  const header = { workbook: 'code,name,current,prior', ledger: GL_COLUMNS,
    period: 'PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode' };
  const lines = [header[profile]];
  for (let i = 0; i < rows; i++) {
    const amount = i % 2 ? '-1.000001' : '1.000001';
    const code = String(i + 1).padStart(8, '0');
    if (profile === 'workbook') lines.push(`${code},Synthetic,${amount},0`);
    if (profile === 'period') lines.push(`FY26,HQ,${code},Synthetic,${amount},QAR,`);
    if (profile === 'ledger') {
      const journal = Math.floor(i / 10);
      const sides = i % 2 ? '0,1.000001' : '1.000001,0';
      lines.push(`FY26,HQ,QAR,J${journal},L${i},D${journal},2026-12-31,ERP,Operator,${code},${sides},QAR,${amount},${amount}`);
    }
  }
  const text = lines.join('\n') + '\n';
  const bytes = Buffer.from(text);
  const started = performance.now();
  let acceptedRows = 0;
  let refusal: string | null = null;
  try {
    if (profile === 'workbook') acceptedRows = parseTrialBalance(text).length;
    if (profile === 'period') {
      const { periods } = parseIntakeCsv(bytes);
      const period = periods[0];
      if (periods.length !== 1 || !period || period.periodCode !== 'FY26') throw new Error('Unexpected period split');
      refusal = period.error;
      acceptedRows = period.parsed?.rows.length ?? 0;
    }
    if (profile === 'ledger') {
      acceptedRows = parseLedgerCsv('synthetic.csv', bytes).transactions.reduce((n, journal) => n + journal.lines.length, 0);
    }
  } catch (error) {
    if (!(error instanceof TrialBalanceValidationError || error instanceof IntakeRefusal || error instanceof LedgerRefusal)) throw error;
    refusal = error.message;
  }
  const elapsedMs = performance.now() - started;
  return { profile, rows, bytes: bytes.length, acceptedRows, elapsedMs, refusal,
    met: refusal === null && acceptedRows === rows && elapsedMs <= 300_000 };
}

if (import.meta.main) {
  const samples = [intakeSample('workbook', 50_000), intakeSample('workbook', 100_000),
    intakeSample('period', 20_000), intakeSample('period', 100_000),
    intakeSample('ledger', 5_000), intakeSample('ledger', 5_002), intakeSample('ledger', 250_000)];
  console.log(JSON.stringify({ stage: 'CSV parsing only', runtime: process.versions.bun, platform: platform(),
    arch: arch(), logicalCpus: cpus().length, memoryBytes: totalmem(), samples }, null, 2));
  if (samples.some(sample => !sample.met)) process.exitCode = 1;
}
