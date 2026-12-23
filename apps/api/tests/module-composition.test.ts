import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env['DATABASE_URL'] ??= 'postgresql://test:test@127.0.0.1:5432/auditsphere';
process.env['REDIS_URL'] ??= 'redis://127.0.0.1:6379';
const server = await import('@auditsphere/server') as unknown as Record<string, object>;
const { AppModule } = await import('../src/main.js');

const source = (path: string) => fileURLToPath(new URL(`../../../packages/server/src/${path}`, import.meta.url));
const domains = {
  commercial: 'CommercialModule', governance: 'GovernanceModule', fieldwork: 'FieldworkModule', reporting: 'ReportingModule',
  practice: 'PracticeModule', microsoft365: 'Microsoft365Module',
};

/** Every file the given one loads at run time, following relative imports and ignoring type-only ones. */
function loadedBy(entry: string) {
  const seen = new Set([entry]);
  for (const file of seen) {
    for (const match of readFileSync(file, 'utf8').matchAll(/^\s*(?:import|export)\s+(type\s+)?[^;'"]*?(?:from\s*)?['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/gm)) {
      const target = resolve(dirname(file), (match[2] ?? match[3])!.replace(/\.js$/, '.ts'));
      if (!match[1] && existsSync(target)) seen.add(target);
    }
  }
  return [...seen];
}

describe('module composition', () => {
  it('keeps AppModule to imports of other modules', () => {
    expect(Reflect.getMetadata('controllers', AppModule) ?? []).toEqual([]);
    expect(Reflect.getMetadata('providers', AppModule) ?? []).toEqual([]);
  });

  it('registers every controller of a domain directory in that domain module', () => {
    for (const [domain, name] of Object.entries(domains)) {
      const directory = source(`modules/${domain}`);
      const declared = readdirSync(directory).filter(file => file.endsWith('.ts'))
        .flatMap(file => [...readFileSync(`${directory}/${file}`, 'utf8').matchAll(/^export class (\w+Controller)\b/gm)].map(match => match[1]!));
      const registered = (Reflect.getMetadata('controllers', server[name]!) as Array<{ name: string }>).map(controller => controller.name);
      expect(registered.sort(), name).toEqual(declared.sort());
    }
  });

  // Test hosts compose controllers from the package root, so a controller missing there goes untested.
  it('exports every domain controller from the package root', () => {
    for (const name of Object.values(domains)) {
      for (const controller of Reflect.getMetadata('controllers', server[name]!) as Array<{ name: string }>)
        expect((server as Record<string, unknown>)[controller.name], controller.name).toBeDefined();
    }
  });

  it('starts the worker from its own entry, which loads no HTTP controller', () => {
    const loaded = loadedBy(source('worker.ts'));
    expect(loaded.length).toBeGreaterThan(50);
    expect(loaded.filter(file => /@Controller\(/.test(readFileSync(file, 'utf8')))).toEqual([]);
    const entry = readFileSync(fileURLToPath(new URL('../../worker/src/main.ts', import.meta.url)), 'utf8');
    expect([...entry.matchAll(/import\('(@auditsphere\/[^']+)'\)/g)].map(match => match[1])).toEqual(['@auditsphere/server/worker']);
  });
});
