import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ExternalPack } from '../../generated/prisma/client.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { uiDate } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';
const stale = () => new UiError(409, 'generation.stale', 'Reload the current group perimeter and source pack.');
const id = z.uuid().toLowerCase().refine(s => !s.startsWith('00000000-0000-0000-0000-000000000000'));
const text = (limit: number) => z.string().max(limit).trim().min(1);
export const amount = z.string().regex(/^-?\d{1,13}(\.\d{1,6})?$/).transform(s => Decimal6.from(s).toString());
const currency = z.string().regex(/^[A-Z]{3}$/);
export const line = z.strictObject({ taxonomyCode: text(100), amount, currency, sourceLineReference: text(200) });
const retained = z.array(line.extend({ id })).min(1).max(500);
type Line = z.infer<typeof line>;
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const compare = (a: Line, b: Line) => ordinal(a.sourceLineReference, b.sourceLineReference) ||
  ordinal(a.taxonomyCode, b.taxonomyCode) || ordinal(a.currency, b.currency) || ordinal(a.amount, b.amount);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
export function normalized(lines: Line[]) {
  return sha([...lines].sort(compare).map(l => [l.taxonomyCode, l.amount, l.currency, l.sourceLineReference].join('|')).join('\n'));
}
export const total = (lines: Line[]) => Decimal6.sum(lines.map(l => Decimal6.from(l.amount))).toString();

// Preserve the source normalized digest. Bind the envelope to actual fields and rows
// instead of the .NET iterator type name produced by the source string.Join overload.
export function digest(p: Omit<ExternalPack, 'lines' | 'packDigest' | 'submittedAt' | 'id' | 'declaredSignedTotal'>,
  declared: string, lines: Line[]) {
  return sha(JSON.stringify(['external-pack-v1', p.firmId, p.groupId, p.scopeId, p.clientId, p.engagementId,
    p.priorPackId, p.version, uiDate(p.periodStart), uiDate(p.periodEnd), p.framework, p.reportingCurrency,
    p.periodBasis, p.taxonomyVersion, p.mappingVersion, p.sourceReference, p.rawSourceHash, p.normalizedSourceDigest,
    declared, p.compatibilityBridgeReference, p.bridgeRequired, p.submittedByUserId,
    [...lines].sort(compare).map(l => [l.taxonomyCode, l.amount, l.currency, l.sourceLineReference])]));
}

export function verify(p: ExternalPack) {
  const parsed = retained.safeParse(p.lines);
  if (!parsed.success) throw stale();
  const lines = parsed.data;
  const declared = p.declaredSignedTotal.toFixed(6);
  if (lines.some(l => l.currency !== p.reportingCurrency) || total(lines) !== declared ||
    normalized(lines) !== p.normalizedSourceDigest || digest(p, declared, lines) !== p.packDigest) throw stale();
  return lines;
}
