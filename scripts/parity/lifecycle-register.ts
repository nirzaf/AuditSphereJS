import { readFileSync, existsSync } from 'node:fs';
import { z } from 'zod';

const schema = z.array(z.strictObject({
  step: z.string().regex(/^[A-X]$/), name: z.string().min(1),
  status: z.enum(['partial', 'unverified', 'verified']),
  evidence: z.string().regex(/^docs\/(evidence|parity\/handoff)\/[\w/.-]+\.md$/),
  remaining: z.string().min(1),
})).length(24);

export function validateLifecycleRegister(input: unknown, exists = existsSync) {
  const rows = schema.parse(input);
  for (const [index, row] of rows.entries()) {
    if (row.step !== String.fromCharCode(65 + index)) throw new Error('Lifecycle steps must be unique and ordered A–X');
    if (row.evidence.includes('..') || !exists(row.evidence)) throw new Error('Missing lifecycle evidence: ' + row.step);
  }
  return rows;
}

if (import.meta.main) {
  const rows = validateLifecycleRegister(JSON.parse(readFileSync('docs/parity/lifecycle.json', 'utf8')));
  console.log(JSON.stringify({ total: rows.length, verified: rows.filter(r => r.status === 'verified').length,
    partial: rows.filter(r => r.status === 'partial').length, unverified: rows.filter(r => r.status === 'unverified').length }));
}
