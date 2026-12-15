#!/usr/bin/env bun
// Writes the AuditSphere (.NET) parity inventory into docs/parity/source/.
// Usage: bun scripts/parity/source-inventory.ts <path-to-AuditSphere-checkout>
// Reads only checked-in files: the Angular route table, the generated OpenAPI contract and the
// Angular feature folders. It never builds or runs the source application.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const source = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('Pass the AuditSphere checkout path');
const out = resolve('docs/parity/source');
mkdirSync(out, { recursive: true });
const sha = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

// 1. Angular routes.
const routesFile = join(source, 'src/AuditSphereOps.Ui/src/app/app.routes.ts');
const routesText = readFileSync(routesFile, 'utf8');
const routeRe = /\{\s*path:\s*'([^']*)'(.*?)\}\s*,?\s*(?=\{\s*path:|\]\s*;|$)/gs;
const routes = [];
for (const m of routesText.matchAll(routeRe)) {
  const rest = m[2];
  const title = /title:\s*'([^']*)'/.exec(rest)?.[1]?.replace(' · AuditSphere', '') ?? '';
  const comp = /import\('\.\/features\/([^']+)'\)\.then\(\(?m\)? => m\.(\w+)\)/.exec(rest);
  const redirect = /redirectTo:\s*'([^']*)'/.exec(rest)?.[1];
  const guard = /canActivate:\s*\[(\w+)\]/.exec(rest)?.[1] ?? '';
  routes.push({ path: m[1], title, feature: comp ? comp[1] : redirect ? `-> ${redirect}` : '', component: comp?.[2] ?? '', guard });
}
writeFileSync(join(out, 'routes.tsv'), ['path\ttitle\tfeature\tcomponent\tguard', ...routes.map(r => [r.path, r.title, r.feature, r.component, r.guard].join('\t'))].join('\n') + '\n');

// 2. OpenAPI operations.
const openapi: { components?: { schemas?: Record<string, unknown> }; paths: Record<string, Record<string, { summary?: string }>> } = JSON.parse(readFileSync(join(source, 'contracts/auditsphere-openapi.json'), 'utf8'));
const ops = [];
for (const [path, item] of Object.entries(openapi.paths)) {
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const op = item[method];
    if (!op) continue;
    const area = path.split('/').slice(1, 4).join('/');
    ops.push({ method: method.toUpperCase(), path, area, summary: (op.summary ?? '').replace(/\s+/g, ' ') });
  }
}
ops.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
writeFileSync(join(out, 'operations.tsv'), ['method\tpath\tarea\tsummary', ...ops.map(o => [o.method, o.path, o.area, o.summary].join('\t'))].join('\n') + '\n');

// 3. Angular feature folder sizes (non-spec TypeScript lines).
const featuresDir = join(source, 'src/AuditSphereOps.Ui/src/app/features');
const lines = (dir: string): number => readdirSync(dir).reduce((sum, name) => {
  const full = join(dir, name);
  if (statSync(full).isDirectory()) return sum + lines(full);
  return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? sum + readFileSync(full, 'utf8').split('\n').length : sum;
}, 0);
const features = readdirSync(featuresDir).map(name => ({ name, lines: lines(join(featuresDir, name)) })).sort((a, b) => b.lines - a.lines);

const byArea: Record<string, number> = {};
for (const o of ops) byArea[o.area] = (byArea[o.area] ?? 0) + 1;
const summary = {
  sourceRepository: 'nirzaf/AuditSphere',
  sourceSha: sha,
  generatedAt: new Date().toISOString().slice(0, 10),
  angularRoutes: routes.length,
  openapiOperations: ops.length,
  openapiSchemas: Object.keys(openapi.components?.schemas ?? {}).length,
  operationsByArea: Object.fromEntries(Object.entries(byArea).sort((a, b) => b[1] - a[1])),
  featureLines: Object.fromEntries(features.map(f => [f.name, f.lines])),
};
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(`AuditSphere ${sha.slice(0, 8)}: ${routes.length} routes, ${ops.length} operations`);
