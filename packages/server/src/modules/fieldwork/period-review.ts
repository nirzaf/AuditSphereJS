import { jsonText } from '../../platform/dotnet-json.js';
import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { IntakeRefusal, type PeriodResult } from './period-intake.js';

type Scope = { firmId: string; userId: string; generation: string; engagementId: string; clientId: string };
type ReportingPeriod = {
  firmId: string; clientId: string; id: string; periodCode: string; startDate: string; endDate: string;
  currency: string; basis: string; status: string; revision: bigint;
};
type ImportedSource = {
  firmId: string; clientId: string; engagementId: string; periodId: string; rawFileSha256Hex: string;
  datasetId: string; importState: string; validationStatus: string;
  operationId: string | null; operationState: string | null;
};

const hash = (json: string) => createHash('sha256').update(json).digest('hex');
// Preserve the reference anonymous object's property names and order. SessionEpoch is an Int64
// JSON number, so emit its validated decimal representation without converting it to a JS number.
function metadata(period: ReportingPeriod) {
  // Keep the original digest for untouched periods. Reopening restores DRAFT but invalidates earlier assent.
  const revision = period.revision === 1n ? '' : `,"Revision":${period.revision}`;
  return `{"Id":${jsonText(period.id)},"PeriodCode":${jsonText(period.periodCode)},"StartDate":${jsonText(period.startDate)},`
    + `"EndDate":${jsonText(period.endDate)},"Currency":${jsonText(period.currency)},"Basis":${jsonText(period.basis)},"Status":${jsonText(period.status)}${revision}}`;
}

export const reportingPeriodDigest = (period: ReportingPeriod) => hash(metadata(period));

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
  if (!/^(0|[1-9][0-9]{0,18})$/.test(generation) || BigInt(generation) > 9223372036854775807n)
    throw new IntakeRefusal('Invalid session generation.');
  const revision = hash(`{"FirmId":${jsonText(firmId)},"UserId":${jsonText(userId)},"SessionEpoch":${generation},`
    + `"engagementId":${jsonText(engagementId)},"clientId":${jsonText(clientId)},"FileSha256":${jsonText(file.fileSha256)},`
    + `"periods":[${applicable.map(metadata).join(',')}]}`);
  const periods = file.periods.map(result => {
    const { periodCode, parsed } = result;
    const period = byCode.get(periodCode);
    const matches = period && parsed ? existing.filter(record => record.firmId === firmId && record.clientId === clientId &&
      record.engagementId === engagementId && record.periodId === period.id && record.rawFileSha256Hex === parsed.rawFileSha256Hex) : [];
    if (matches.length > 1) throw new IntakeRefusal('Duplicate source identities require reconciliation.');
    const source = matches[0];
    return {
      periodCode, periodId: period?.id ?? null, periodRevision: period ? reportingPeriodDigest(period) : null,
      rowCount: parsed?.rows.length ?? 0, currency: parsed?.currency ?? null, netTotal: parsed?.netTotal ?? null,
      balanced: parsed?.netTotal === '0.000000', error: refusal(result, period),
      datasetId: source?.datasetId ?? null, importState: source?.importState ?? null, validationStatus: source?.validationStatus ?? null,
      operationId: source?.operationId ?? null, operationState: source?.operationState ?? null,
    };
  });
  return { engagementId, clientId, fileSha256: file.fileSha256, revision,
    canImport: periods.length > 0 && periods.every(item => !item.error && item.periodId !== null && item.balanced), periods };
}
