import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inventoryRows, validateAreas } from './matrix-validation.ts';

const verbs = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace'] as const;
const inventoryColumns = ['method', 'path', 'area', 'summary'];
const matrixHeader = 'surface\tarea\tmethod\tpath\ttarget candidate\tverification\tscenario evidence';
const placeholder = /^(?:none|pending|unverified|tbd|n\/?a|-|—)$/i;

function compareIdentities(expected: ReadonlySet<string>, actual: ReadonlySet<string>, label: string) {
  const missing = [...expected].filter(key => !actual.has(key));
  const extra = [...actual].filter(key => !expected.has(key));
  if (missing.length || extra.length) {
    throw new Error(`${label} differs from the source inventory: ${missing.length} missing [${missing.slice(0, 3).join(', ')}], ${extra.length} extra [${extra.slice(0, 3).join(', ')}]`);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function summarizeLocalParity(
  inventory: string, matrix: string, expectedCount: number, expectedAreas: Record<string, number>, sourceContract?: unknown,
) {
  const rows = inventoryRows(inventory, inventoryColumns, expectedCount);
  validateAreas(rows, expectedAreas);
  const expected = new Map(rows.map(([method, path, area]) => [`${method} ${path}`, area]));
  if (sourceContract !== undefined) {
    if (!record(sourceContract) || !record(sourceContract.paths)) throw new Error('Invalid reference OpenAPI paths');
    const ids = new Set<string>();
    for (const [path, item] of Object.entries(sourceContract.paths)) {
      if (!path.startsWith('/') || !record(item)) throw new Error('Invalid reference OpenAPI path: ' + path);
      for (const verb of verbs) {
        if (!Object.hasOwn(item, verb)) continue;
        if (!record(item[verb])) throw new Error('Invalid reference OpenAPI operation: ' + verb + ' ' + path);
        ids.add(`${verb.toUpperCase()} ${path}`);
      }
    }
    compareIdentities(new Set(expected.keys()), ids, 'Reference OpenAPI');
  }

  const [header, ...lines] = matrix.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n');
  if (header !== matrixHeader) throw new Error('Unexpected parity matrix header');
  const seen = new Set<string>();
  const areas = new Map<string, { area: string; mapped: number; total: number }>();
  let mapped = 0;
  for (const [index, line] of lines.entries()) {
    const fields = line.split('\t');
    const [surface, area, method, path, candidate] = fields;
    if (fields.length !== 7 || (surface !== 'Angular' && surface !== 'HTTP')) {
      throw new Error(`Malformed parity matrix row ${index + 2}`);
    }
    if (surface === 'Angular') continue;
    const key = `${method} ${path}`;
    if (seen.has(key)) throw new Error('Duplicate HTTP matrix operation: ' + key);
    seen.add(key);
    if (expected.has(key) && expected.get(key) !== area) throw new Error('Incorrect matrix area: ' + key);
    const counts = areas.get(area) ?? { area, mapped: 0, total: 0 };
    counts.total++;
    if (candidate.trim() && !placeholder.test(candidate.trim())) {
      mapped++;
      counts.mapped++;
    }
    areas.set(area, counts);
  }
  compareIdentities(new Set(expected.keys()), seen, 'Parity matrix HTTP operations');

  return {
    metric: 'mapped_http_operations_only',
    total: seen.size,
    mapped,
    unmapped: seen.size - mapped,
    percentage: Math.round(1000 * mapped / seen.size) / 10,
    areas: [...areas.values()].map(x => ({ ...x, unmapped: x.total - x.mapped }))
      .sort((a, b) => b.unmapped - a.unmapped || a.area.localeCompare(b.area)),
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1) throw new Error('Usage: bun --bun run parity:report [read-only .NET checkout]');
  const git = (cwd: string, ...command: string[]) =>
    execFileSync('git', ['--no-optional-locks', '-C', cwd, ...command], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const pinned = JSON.parse(readFileSync('docs/parity/source/summary.json', 'utf8')) as {
    sourceSha: string; openapiOperations: number; operationsByArea: Record<string, number>;
  };
  const target = git('.', 'rev-parse', 'HEAD').trim();
  const source = args[0] ? resolve(args[0]) : undefined;
  const reference = source ? git(source, 'rev-parse', 'HEAD').trim() : null;
  const contract = source ? JSON.parse(git(source, 'show', `${reference}:contracts/auditsphere-openapi.json`)) : undefined;
  const summary = summarizeLocalParity(
    readFileSync('docs/parity/source/operations.tsv', 'utf8'), readFileSync('docs/parity/matrix.tsv', 'utf8'),
    pinned.openapiOperations, pinned.operationsByArea, contract,
  );
  console.log(JSON.stringify({
    target, targetDirty: Boolean(git('.', 'status', '--porcelain').trim()),
    inventoryReference: pinned.sourceSha, checkedReference: reference, ...summary,
  }, null, 2));
}
