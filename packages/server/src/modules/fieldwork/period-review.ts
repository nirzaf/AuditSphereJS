import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { IntakeRefusal, type PeriodResult } from './period-intake.js';

type Scope = { firmId: string; userId: string; generation: string; engagementId: string; clientId: string };
type ReportingPeriod = {
  firmId: string; clientId: string; id: string; periodCode: string; startDate: string; endDate: string;
  currency: string; basis: string; status: string;
};
type ImportedSource = {
  firmId: string; clientId: string; engagementId: string; periodId: string; rawFileSha256Hex: string;
  datasetId: string; importState: string; validationStatus: string;
  operationId: string | null; operationState: string | null;
};

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const metadata = (period: ReportingPeriod) => ({
  id: period.id, periodCode: period.periodCode, startDate: period.startDate, endDate: period.endDate,
  currency: period.currency, basis: period.basis, status: period.status,
});

function refusal(result: PeriodResult, period: ReportingPeriod | undefined) {
  const { periodCode: code, parsed } = result;
  if (!parsed) return result.error;
  if (!period) return `No reporting period ${code} exists for this client.`;
  if (period.status === 'CLOSED') return `Period ${code} is closed.`;
  if (period.currency.toUpperCase() !== parsed.currency) return `Period ${code} currency does not match the source.`;
  if (new Set(parsed.rows.map(row => row.entity)).size !== 1) return `Period ${code} must contain exactly one legal entity.`;
  const net = Decimal6.from(parsed.netTotal);
  if (net.minor !== 0n) {
    const formatted = net.toFixed(2);
    const value = formatted === '0.00' || formatted === '-0.00' ? net.toFixed() : formatted;
    return `Period ${code} does not balance (net ${value}).`;
  }
  return null;
}

/** Recovery matches the split bytes for each period. Advancing validation on a previous
 * period cannot invalidate assent for the remaining periods in the same reviewed file. */
export function reviewIntake(scope: Scope, file: { fileSha256: string; periods: PeriodResult[] },
  candidates: readonly ReportingPeriod[], existing: readonly ImportedSource[]) {
  const { firmId, clientId, engagementId, userId, generation } = scope;
  const codes = new Set(file.periods.map(row => row.periodCode));
  const applicable = candidates.filter(p => p.firmId === firmId && p.clientId === clientId && codes.has(p.periodCode.toUpperCase()))
    .sort((a, b) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
  const byCode = new Map(applicable.map(p => [p.periodCode.toUpperCase(), p]));
  if (byCode.size !== applicable.length) throw new IntakeRefusal('Reporting period codes must be unique for the client.');
  const revision = hash({ firmId, userId, generation, engagementId, clientId, fileSha256: file.fileSha256, periods: applicable.map(metadata) });
  const periods = file.periods.map(result => {
    const { periodCode, parsed } = result;
    const period = byCode.get(periodCode);
    const matches = period && parsed ? existing.filter(record => record.firmId === firmId && record.clientId === clientId &&
      record.engagementId === engagementId && record.periodId === period.id && record.rawFileSha256Hex === parsed.rawFileSha256Hex) : [];
    if (matches.length > 1) throw new IntakeRefusal('Duplicate source identities require reconciliation.');
    const source = matches[0];
    return {
      periodCode, periodId: period?.id ?? null, periodRevision: period ? hash(metadata(period)) : null,
      rowCount: parsed?.rows.length ?? 0, currency: parsed?.currency ?? null, netTotal: parsed?.netTotal ?? null,
      balanced: parsed?.netTotal === '0.000000', error: refusal(result, period),
      datasetId: source?.datasetId ?? null, importState: source?.importState ?? null, validationStatus: source?.validationStatus ?? null,
      operationId: source?.operationId ?? null, operationState: source?.operationState ?? null,
    };
  });
  return { engagementId, clientId, fileSha256: file.fileSha256, revision,
    canImport: periods.length > 0 && periods.every(item => !item.error && item.periodId !== null && item.balanced), periods };
}
