import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

// Domain calculations must stay pure: no HTTP framework, provider, queue, storage, environment or
// database dependency anywhere in their import graph. The list names the calculation modules that
// own professional figures (sampling, materiality, risk owner level, acceptance scoring, quotation
// arithmetic, journal risk, mapping totals, analytics and progress) and the money type they use.
const root = resolve('packages/server/src');
const calculations = [
  'platform/decimal6.ts',
  'modules/fieldwork/sampling.ts',
  'modules/fieldwork/journal-risk-analysis.ts',
  'modules/fieldwork/mapping-workbench.ts',
  'modules/fieldwork/client-operational-journal-calculator.ts',
  'modules/fieldwork/ledger-completeness.ts',
  'modules/governance/materiality.ts',
  'modules/governance/period-materiality.ts',
  'modules/governance/risk-owner-level.ts',
  'modules/commercial/acceptance-rules.ts',
  'modules/commercial/quotation.ts',
  'modules/practice/analytics.ts',
  'modules/practice/engagement-progress-calculator.ts',
];
const allowedPackages = new Set(['node:crypto', 'node:util']);
const forbiddenText: Array<[RegExp, string]> = [
  [/\bfetch\s*\(/, 'calls fetch'],
  [/\bprocess\.env\b/, 'reads the environment'],
  [/\$queryRaw|\$executeRaw|\$transaction/, 'runs database statements'],
];

// Value imports only: `import type` and `export type` are erased and carry no runtime dependency.
function specifiers(source: string) {
  const found: string[] = [];
  for (const match of source.matchAll(/^\s*(import|export)\s+(?!type\b)[^;]*?from\s*['"]([^'"]+)['"]/gm)) found.push(match[2]!);
  for (const match of source.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) found.push(match[1]!);
  for (const match of source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) found.push(match[1]!);
  return found;
}

function graph(entry: string) {
  const problems: string[] = [];
  const seen = new Set<string>();
  const queue = [join(root, entry)];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const name = relative(root, file);
    const source = readFileSync(file, 'utf8');
    for (const [pattern, message] of forbiddenText) if (pattern.test(source)) problems.push(`${name} ${message}`);
    for (const specifier of specifiers(source)) {
      if (!specifier.startsWith('.')) {
        if (!allowedPackages.has(specifier)) problems.push(`${name} imports ${specifier}`);
        continue;
      }
      const target = resolve(dirname(file), specifier.replace(/\.js$/, '.ts'));
      if (!target.startsWith(root + '/') || !existsSync(target)) { problems.push(`${name} imports unresolved ${specifier}`); continue; }
      const targetName = relative(root, target);
      if (/^generated\/|^platform\/(db|authorization|outbox|storage|queue|redis|notifications|staff-session|ui-errors)/.test(targetName) || targetName.startsWith('modules/microsoft365/'))
        problems.push(`${name} imports ${targetName}`);
      queue.push(target);
    }
  }
  return { problems, files: [...seen].map(file => relative(root, file)).sort() };
}

describe('[AC-54] domain calculation code has no HTTP, provider, environment or database dependency', () => {
  for (const entry of calculations) {
    it(entry, () => {
      const { problems, files } = graph(entry);
      expect(problems).toEqual([]);
      expect(files).toContain(entry);
    });
  }

  it('detects a forbidden dependency anywhere in the graph', () => {
    expect(specifiers("import type { Prisma } from '../generated/prisma/client.js';\nimport { Decimal6 } from './decimal6.js';")).toEqual(['./decimal6.js']);
    expect(specifiers("export { db } from './db.js';\nimport('./outbox.js');")).toEqual(['./db.js', './outbox.js']);
    expect(graph('platform/decimal-input.ts').problems).toEqual([]);
    expect(graph('modules/fieldwork/period-ui.ts').problems.some(problem => problem.includes('platform/db'))).toBe(true);
  });
});
