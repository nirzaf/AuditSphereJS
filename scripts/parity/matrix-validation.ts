import { deepStrictEqual } from 'node:assert';

/** Recognize literal route decorators, including an inherited controller path (@Get() / @Post()). */
export function literalControllerRoutes(source: string) {
  const normalize = (path: string) => path.replace(/\{[^/}]+\}|:[^/]+/g, '{}');
  const routes: string[] = [];
  for (const block of source.split('@Controller(').slice(1)) {
    const prefix = /^['"]([^'"]+)['"]\)/.exec(block)?.[1];
    if (!prefix) continue;
    for (const [, verb, suffix = ''] of block.matchAll(/@(Get|Post|Patch|Put|Delete)\(\s*(?:['"]([^'"]*)['"])?\s*\)/g)) {
      routes.push(verb.toUpperCase() + ' ' + normalize(prefix === '/' ? '/' + suffix : '/' + prefix + (suffix ? '/' + suffix : '')));
    }
  }
  return routes;
}

export function inventoryRows(tsv: string, columns: string[], count: number) {
  const [header, ...lines] = tsv.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n');
  if (header !== columns.join('\t')) throw new Error('Unexpected inventory header: ' + header);
  if (!Number.isSafeInteger(count) || count <= 0 || lines.length !== count)
    throw new Error(`Expected ${count} inventory rows, found ${lines.length}`);
  const keys = new Set();
  return lines.map((line, index) => {
    const values = line.split('\t');
    if (values.length !== columns.length) throw new Error('Malformed inventory row ' + (index + 2));
    const [first, path] = values;
    const http = columns[0] === 'method';
    if (http && (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(first) || !path.startsWith('/')))
      throw new Error('Invalid operation at row ' + (index + 2));
    // Angular's empty path is the root redirect. Different verbs on the same URL are distinct.
    const key = http ? first + ' ' + path : first;
    if (keys.has(key)) throw new Error('Duplicate inventory entry: ' + key);
    keys.add(key);
    return values;
  });
}

export function validateAreas(operations: string[][], expected: Record<string, number>) {
  const areas = new Map();
  for (const [, , area] of operations) areas.set(area, (areas.get(area) ?? 0) + 1);
  deepStrictEqual(Object.fromEntries(areas), expected, 'Operation counts by area differ from the source summary');
}

export function checkMatrix(actual: string, expected: string) {
  const lines = actual.replaceAll('\r\n', '\n').split('\n');
  const target = expected.split('\n');
  for (let index = 0; index < Math.max(lines.length, target.length); index++) {
    if (lines[index] !== target[index])
      throw new Error(`Parity matrix differs at line ${index + 1}. Run bun scripts/parity/matrix.ts and review the diff.`);
  }
}

/** A hosted render records a role and route, never an entire workflow. */
export function renderedScreens(tsv: string, sourcePaths: Set<string>, count: number) {
  const rendered = new Map<string, string>();
  for (const [path, role, result] of inventoryRows(tsv, ['path', 'role', 'result'], count)) {
    if (!sourcePaths.has(path) || !['admin', 'partner', 'finance'].includes(role) ||
        !['PASS', 'PENDING', 'FAIL'].includes(result)) throw new Error('Invalid screen evidence for ' + path);
    if (result === 'PASS') rendered.set(path, role);
  }
  return rendered;
}
