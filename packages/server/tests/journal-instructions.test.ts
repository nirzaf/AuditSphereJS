import { describe, expect, it } from 'bun:test';
import { JOURNAL_INSTRUCTIONS_MAX_BYTES, renderJournalInstructions, type JournalInstructionInput } from '../src/modules/fieldwork/journal-instructions.js';

const journalId = '21111111-1111-4111-8111-111111111111';
const datasetId = '32222222-2222-4222-8222-222222222222';
const periodId = '43333333-3333-4333-8333-333333333333';
const fixture: JournalInstructionInput = {
  journalId, journalNumber: 'ADJ / 7', journalRevision: 3, journalStatus: 'Submitted', baseDatasetId: datasetId,
  sourceRevision: 1, sourceKind: 'Raw', sourceRawSha256: 'a'.repeat(64), sourceNormalizedDigest: 'b'.repeat(64),
  sourceProfileVersion: 'tb-signed-net.v1', legalEntity: 'ENTITY-1', periodId, periodCode: 'FY-2026',
  periodStart: '2026-01-01', periodEnd: '2026-12-31', bookId: null, bookCode: null, basis: 'IFRS', currency: 'QAR',
  purpose: 'REPORTING_ADJUSTMENT', origin: 'AUDIT_PROPOSED', reason: 'Reclassification',
  journalEvidenceReference: 'WP-5', managementDecision: 'PARTIAL', managementEvidenceMode: 'OFFLINE',
  managementEvidenceReference: 'Signed response reference only', managementDecidedAt: '2026-12-16T10:47:30.120045Z',
  lines: [{ accountCode: '6001', debit: '9007199254.740993', credit: '0.000000' },
    { accountCode: '4001', debit: '0', credit: '9007199254.740993' }],
};

describe('verified journal instruction CSV', () => {
  it('retains source column names, revision context, the non-posting watermark and exact decimal text', () => {
    const file = renderJournalInstructions(fixture);
    expect(file.fileName).toBe('auditsphere-adjustment-ADJ---7-r3.csv');
    const [header, first, second, tail] = new TextDecoder().decode(file.bytes).split('\n');
    expect(header.split(',')).toHaveLength(32);
    expect(header).toBe([
      '"export_type","external_posting_status","journal_id","journal_number","journal_revision","journal_status"',
      '"base_dataset_id","source_revision","source_kind","source_raw_sha256","source_normalized_digest"',
      '"source_profile_version","legal_entity","period_id","period_code","period_start","period_end"',
      '"book_id","book_code","basis","currency","purpose","origin","reason","journal_evidence_reference"',
      '"management_decision","management_evidence_mode","management_evidence_reference","management_decided_at"',
      '"account_code","debit","credit"',
    ].join(','));
    expect(first).toBe([
      '"ADJUSTMENT_INSTRUCTION","NOT_PROOF_OF_EXTERNAL_POSTING"', `"${journalId}","ADJ / 7",3,"Submitted","${datasetId}",1,"Raw"`,
      `"${fixture.sourceRawSha256}","${fixture.sourceNormalizedDigest}","tb-signed-net.v1","ENTITY-1"`,
      `"${periodId}","FY-2026","2026-01-01","2026-12-31","","","IFRS","QAR"`,
      '"REPORTING_ADJUSTMENT","AUDIT_PROPOSED","Reclassification","WP-5","PARTIAL","OFFLINE","Signed response reference only"',
      '"2026-12-16T10:47:30.1200450+00:00","6001",9007199254.740993,0',
    ].join(','));
    expect(second.endsWith('"4001",0,9007199254.740993')).toBe(true);
    expect(tail).toBe('');
  });

  it('quotes punctuation and neutralizes formula-looking text after hidden whitespace or control characters', () => {
    const result = renderJournalInstructions({ ...fixture, journalNumber: '../../', reason: ' \t=1+1',
      journalEvidenceReference: '\u200b+1', managementEvidenceReference: 'Reference "A", note' });
    const raw = new TextDecoder().decode(result.bytes);
    expect(result.fileName).toBe('auditsphere-adjustment-journal-r3.csv');
    expect(raw).toContain('"\' \t=1+1"');
    expect(raw).toContain('"\'\u200b+1"');
    expect(raw).toContain('"Reference ""A"", note"');
  });

  it('rejects unsupported state, invalid provenance, malformed dates and values, and unbalanced lines', () => {
    const invalid = (overrides: Partial<JournalInstructionInput>) =>
      expect(() => renderJournalInstructions({ ...fixture, ...overrides })).toThrow(RangeError);
    invalid({ sourceNormalizedDigest: '' });
    invalid({ journalRevision: Number.MAX_SAFE_INTEGER + 1 });
    invalid({ periodEnd: '2026-02-29' });
    invalid({ managementDecidedAt: '2026-12-16T10:47:30.120045+01:00' });
    invalid({ bookCode: 'orphan' });
    invalid({ managementEvidenceReference: ' ' });
    invalid({ lines: [{ ...fixture.lines[0], debit: '9e3' }, fixture.lines[1]] });
    invalid({ lines: [{ ...fixture.lines[0], debit: '0.1234567' }, fixture.lines[1]] });
    invalid({ lines: [{ ...fixture.lines[0], debit: '-1' }, fixture.lines[1]] });
    invalid({ lines: [{ ...fixture.lines[0], credit: '1' }, fixture.lines[1]] });
    invalid({ lines: [{ ...fixture.lines[0], debit: '1' }, fixture.lines[1]] });
  });

  it('rejects CSV output beyond the byte budget before exposing a file', () => {
    expect(JOURNAL_INSTRUCTIONS_MAX_BYTES).toBe(8388608);
    const lines = Array.from({ length: 500 }, (_, i) =>
      ({ accountCode: String(i + 1), debit: i < 250 ? '1' : '0', credit: i < 250 ? '0' : '1' }));
    expect(() => renderJournalInstructions({ ...fixture, lines, reason: '中'.repeat(4000),
      journalEvidenceReference: '中'.repeat(2000), managementEvidenceReference: '中'.repeat(2000) })).toThrow(/export byte limit/);
  });
});
