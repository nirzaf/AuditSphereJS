import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import { invalidPackage, type Schedules } from './package-request.js';
import { ordinal, statementHash } from './statement-json.js';

const ids = z.array(z.uuid().toLowerCase()).max(2000);
const retained = z.strictObject({ notes: ids, disclosures: ids, equity: ids, transfers: ids.max(100),
  allocations: z.array(ids.max(100)).max(2000), noteHash: z.string().regex(/^[a-f0-9]{64}$/) });
type Sources = Omit<z.infer<typeof retained>, 'noteHash'>;
type Notes = { id: string; currency: string; schedules?: Pick<Schedules, 'noteLines' | 'disclosures'> | null;
  sources: Pick<Sources, 'notes' | 'disclosures'> };
const mismatch = () => invalidPackage('The statement source identities do not match the retained package.');

// FinancialStatementService.ComputeNoteSourceManifestHash. The package request is immutable,
// so retain identities in request order, then sort the projected records for the digest.
export function noteSourceHash(packages: Notes[]) {
  const ordered = [...packages].sort((a, b) => ordinal(a.id, b.id));
  if (!ordered.length || ordered.length > 2 || ordered[0]?.id === ordered[1]?.id) throw mismatch();
  return statementHash({ Version: 'auditsphere.statement-note-source-manifest.v1',
    Packages: ordered.map(({ id, currency, schedules, sources }) => {
      const notes = schedules?.noteLines ?? [], disclosures = schedules?.disclosures ?? [];
      if (notes.length !== sources.notes.length || disclosures.length !== sources.disclosures.length ||
          notes.some(n => n.sourceAllocations?.length)) throw mismatch();
      return { PackageId: id,
        NoteLines: notes.map((n, i) => ({ Id: sources.notes[i]!, NoteCode: n.noteCode.toUpperCase(),
          FaceDestinationCode: n.faceDestinationCode, Amount: Decimal6.fromInput(n.amount), Currency: currency,
          EvidenceReference: n.evidenceReference })).sort((a, b) => ordinal(a.NoteCode, b.NoteCode) ||
            ordinal(a.FaceDestinationCode, b.FaceDestinationCode) || ordinal(a.Id, b.Id)),
        Disclosures: disclosures.map((d, i) => ({ Id: sources.disclosures[i]!, Code: d.code.toUpperCase(),
          Response: d.notApplicable ? '' : d.response, NotApplicable: d.notApplicable,
          Rationale: d.notApplicable ? d.rationale ?? null : null })).sort((a, b) => ordinal(a.Code, b.Code) || ordinal(a.Id, b.Id)) };
    }) });
}

export function createStatementSources(id: string, currency: string, schedules?: Schedules | null) {
  const assign = (rows?: readonly unknown[] | null) => (rows ?? []).map(() => randomUUID());
  const sources = { notes: assign(schedules?.noteLines), disclosures: assign(schedules?.disclosures),
    equity: assign(schedules?.equityLines), transfers: assign(schedules?.equityTransfers),
    allocations: (schedules?.cashFlowLines ?? []).map(m => assign(m.sourceAllocations)) };
  return { ...sources, noteHash: noteSourceHash([{ id, currency, schedules, sources }]) };
}

export function readStatementSources(value: unknown, id: string, currency: string, schedules?: Schedules | null) {
  const parsed = retained.safeParse(value);
  if (!parsed.success) throw mismatch();
  const sources = parsed.data;
  const rows = [...sources.notes, ...sources.disclosures, ...sources.equity, ...sources.transfers, ...sources.allocations.flat()];
  if (new Set(rows).size !== rows.length || sources.equity.length !== (schedules?.equityLines?.length ?? 0) ||
      sources.transfers.length !== (schedules?.equityTransfers?.length ?? 0) ||
      sources.allocations.length !== (schedules?.cashFlowLines.length ?? 0) ||
      sources.allocations.some((a, i) => a.length !== (schedules?.cashFlowLines[i]?.sourceAllocations?.length ?? 0)) ||
      sources.noteHash !== noteSourceHash([{ id, currency, schedules, sources }])) throw mismatch();
  return sources;
}
