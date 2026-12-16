import { z } from 'zod';

export const requiredPackageChecks = [
  'TB_BALANCED', 'MAPPING_COMPLETE', 'ADJUSTMENTS_REPRODUCIBLE', 'PACKAGE_BALANCED',
  'STATEMENT_CROSS_CAST', 'ACCOUNTING_EQUATION', 'EQUITY_ROLLFORWARD', 'EQUITY_PROFIT',
  'COMPARATIVE_CONSISTENCY', 'NOTE_TO_FACE_TOTALS', 'CASH_FLOW_SOURCE_LINEAGE',
];
const checks = z.array(z.object({ code: z.string(), passed: z.boolean() }));

// Build-time validation only. Independent approval and source currentness are separate gates.
export function packageValidationStatus(supplementaryHash: string | null, validations: unknown) {
  const rows = checks.safeParse(validations);
  if (!supplementaryHash || !rows.success) return 'REVIEW_REQUIRED';
  for (const code of requiredPackageChecks) {
    const matches = rows.data.filter(v => v.code === code);
    if (matches.length !== 1 || !matches[0]?.passed) return 'REVIEW_REQUIRED';
  }
  return 'VALIDATED';
}
