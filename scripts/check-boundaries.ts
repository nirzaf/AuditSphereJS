import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const modules = ['commercial', 'governance', 'fieldwork', 'reporting', 'practice', 'microsoft365'];
/**
 * Platform mechanisms do not depend on domain modules. Each exception names one file, the facade it may import and
 * nothing else; a new entry is an architecture change.
 */
export const PLATFORM_EXCEPTIONS: Record<string, { from: string; names: string[] }> = {
  // Portal grants honour the commercial advance-clearance rule, which only Commercial can judge.
  'portal-auth.ts': { from: '../modules/commercial/public.js', names: ['commercialOnboardingCleared'] },
  // Global search includes the technical library, which Practice owns.
  'ui-profile-controller.ts': { from: '../modules/practice/public.js', names: ['searchLibrary'] },
};

/** Every module specifier a file loads: imports, re-exports, side-effect imports, dynamic imports and require. */
function specifiers(source: string): Array<{ specifier: string; clause: string | null }> {
  const found: Array<{ specifier: string; clause: string | null }> = [];
  for (const match of source.matchAll(/\b(?:import|export)\b([^'"`;()=]*?)\bfrom\s*['"]([^'"]+)['"]/g))
    found.push({ specifier: match[2]!, clause: match[1]!.trim() });
  for (const match of source.matchAll(/(?:\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"`]([^'"`]+)['"`]/g))
    found.push({ specifier: match[1]!, clause: null });
  return found;
}

export function violations(source: string, owner: string) {
  const errors: string[] = [];
  if (owner === 'web' && /@auditsphere\/server|@prisma\/|packages\/server/.test(source)) errors.push('browser imports server persistence');
  if (/from\s*['"][^'"]*apps\/(api|worker)\/src/.test(source)) errors.push('shared code imports app entrypoint');
  for (const { specifier } of specifiers(source))
    for (const other of modules.filter(module => module !== owner))
      if (specifier.includes(`../${other}/`) && !specifier.endsWith(`/${other}/public.js`)) errors.push(`${owner} imports private ${other} implementation`);
  return errors;
}

/** `file` is the path below platform/. */
export function platformViolations(source: string, file: string) {
  const errors: string[] = [];
  const allowed = PLATFORM_EXCEPTIONS[file];
  for (const { specifier, clause } of specifiers(source)) {
    if (!specifier.startsWith('.') || !posix.join('platform', posix.dirname(file), specifier).startsWith('modules/')) continue;
    const named = clause?.match(/^(?:type\s+)?\{([^}]*)\}$/)?.[1]?.split(',').map(name => name.trim()).filter(Boolean);
    if (allowed && specifier === allowed.from && named?.every(name => allowed.names.includes(name))) continue;
    errors.push(`platform depends on ${specifier}`);
  }
  return errors;
}

/**
 * Import cycles that remain. Release authorization reads the Partner's current completion plan, which is judged by the
 * same gate evaluation that reads release evidence; splitting that gate is a separate change. It may shrink, never grow.
 */
export const KNOWN_CYCLES: string[][] = [[
  'modules/governance/lifecycle.ts', 'modules/practice/statutory-milestones.ts', 'modules/reporting/audit-completion.ts',
  'modules/reporting/audit-release.ts', 'modules/reporting/records-archive.ts',
]];

const isFacade = (file: string) => file.endsWith('/public.ts');

/**
 * Load-time import cycles between server files, following each symbol through the public.ts facades to the file that
 * declares it: a facade re-exports many files, which would otherwise make every user of it look dependent on all of them.
 * Keys are paths below the server source directory. Type-only imports load nothing and are ignored.
 */
export function importCycles(files: ReadonlyMap<string, string>): string[][] {
  const parsed = new Map([...files].map(([file, source]) => [file, ts.createSourceFile(file, source, ts.ScriptTarget.Latest)]));
  const resolve = (from: string, specifier: ts.Expression | undefined) => {
    if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) return null;
    const target = posix.join(posix.dirname(from), specifier.text).replace(/\.js$/, '.ts');
    return files.has(target) ? target : null;
  };
  /** The files that declare the given names of a target; every file behind a facade when no names are known. */
  const declaring = (target: string, names: string[] | null, seen = new Set<string>()): string[] => {
    if (!isFacade(target) || seen.has(target)) return [target];
    seen.add(target);
    return parsed.get(target)!.statements.flatMap(statement => {
      if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) return [];
      const next = resolve(target, statement.moduleSpecifier);
      if (!next) return [];
      const clause = statement.exportClause;
      if (!clause || !ts.isNamedExports(clause)) return declaring(next, names, seen);
      const wanted = clause.elements.filter(element => !element.isTypeOnly && (!names || names.includes(element.name.text)));
      return wanted.length ? declaring(next, wanted.map(element => (element.propertyName ?? element.name).text), seen) : [];
    });
  };
  const graph = new Map<string, Set<string>>();
  for (const [file, source] of parsed) {
    if (isFacade(file)) continue;
    const edges = new Set<string>();
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) {
        const target = resolve(file, statement.moduleSpecifier);
        const clause = statement.importClause;
        if (!target || clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings) && !clause.name) {
          const names = bindings.elements.filter(element => !element.isTypeOnly).map(element => (element.propertyName ?? element.name).text);
          if (names.length) for (const found of declaring(target, names)) edges.add(found);
        } else for (const found of declaring(target, null)) edges.add(found);
      } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        const target = resolve(file, statement.moduleSpecifier);
        const clause = statement.exportClause;
        const names = clause && ts.isNamedExports(clause)
          ? clause.elements.filter(element => !element.isTypeOnly).map(element => (element.propertyName ?? element.name).text) : null;
        if (target && names?.length !== 0) for (const found of declaring(target, names)) edges.add(found);
      }
    }
    graph.set(file, edges);
  }
  // Tarjan's strongly connected components.
  const index = new Map<string, number>(), low = new Map<string, number>(), stack: string[] = [], cycles: string[][] = [];
  const visit = (file: string) => {
    index.set(file, index.size); low.set(file, index.get(file)!); stack.push(file);
    for (const next of graph.get(file)!) {
      if (!graph.has(next)) continue;
      if (!index.has(next)) { visit(next); low.set(file, Math.min(low.get(file)!, low.get(next)!)); }
      else if (stack.includes(next)) low.set(file, Math.min(low.get(file)!, index.get(next)!));
    }
    if (low.get(file) !== index.get(file)) return;
    const component = stack.splice(stack.indexOf(file));
    if (component.length > 1) cycles.push(component.sort());
  };
  for (const file of graph.keys()) if (!index.has(file)) visit(file);
  return cycles.sort((a, b) => a[0]!.localeCompare(b[0]!));
}

export const cycleViolations = (cycles: string[][]) => cycles
  .filter(cycle => !KNOWN_CYCLES.some(known => cycle.every(file => known.includes(file))))
  .map(cycle => `import cycle: ${cycle.join(', ')}`);

/** The one module that creates the pooled database client, and the committed list of files that still import it. */
const DATABASE_MODULE = 'platform/db.ts';
export const DATABASE_IMPORT_BASELINE = 'scripts/database-import-baseline.txt';

/** Server files that take the client straight from its module. Type-only imports take nothing and are ignored. */
export function databaseImporters(files: ReadonlyMap<string, string>): string[] {
  const loads = (file: string, specifier: ts.Expression | undefined) => !!specifier && ts.isStringLiteral(specifier) &&
    specifier.text.startsWith('.') && posix.join(posix.dirname(file), specifier.text).replace(/\.js$/, '.ts') === DATABASE_MODULE;
  return [...files].filter(([file, source]) => {
    let found = false;
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) && loads(file, node.moduleSpecifier)) {
        const clause = node.importClause;
        const bindings = clause?.namedBindings;
        const onlyTypes = clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          (!!bindings && ts.isNamedImports(bindings) && !clause.name && bindings.elements.every(element => element.isTypeOnly));
        found ||= !onlyTypes;
      } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && loads(file, node.moduleSpecifier)) found = true;
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && loads(file, node.arguments[0])) found = true;
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest));
    return found;
  }).map(([file]) => file).sort();
}

export function databaseImportViolations(importers: string[], baseline: string[]) {
  return [
    ...importers.filter(file => !baseline.includes(file)).map(file => `${file} imports the database client directly; take it by injection (DATABASE) or as a transaction argument`),
    ...baseline.filter(file => !importers.includes(file)).map(file => `${file} no longer imports the database client; remove it from ${DATABASE_IMPORT_BASELINE}`),
  ];
}

export function check() {
  const errors: string[] = [];
  const sources = (base: string) => readdirSync(base, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.ts')).map(file => [file.replaceAll('\\', '/'), readFileSync(`${base}/${file}`, 'utf8')] as const);
  for (const owner of [...modules, 'web']) {
    const base = owner === 'web' ? 'apps/web/src' : `packages/server/src/modules/${owner}`;
    for (const [file, source] of sources(base)) for (const message of violations(source, owner)) errors.push(`${base}/${file}: ${message}`);
  }
  const platform = 'packages/server/src/platform';
  for (const [file, source] of sources(platform)) for (const message of platformViolations(source, file)) errors.push(`${platform}/${file}: ${message}`);
  const server = 'packages/server/src';
  const serverFiles = new Map(sources(server).filter(([file]) => !file.startsWith('generated/')));
  errors.push(...cycleViolations(importCycles(serverFiles)));
  errors.push(...databaseImportViolations(databaseImporters(serverFiles), readFileSync(DATABASE_IMPORT_BASELINE, 'utf8').split('\n').filter(Boolean)));
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('Module, platform, cycle, database and browser import boundaries passed');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) check();
