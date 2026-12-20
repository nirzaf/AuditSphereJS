import { readFile } from 'node:fs/promises';
import { expect, test } from 'bun:test';
import { checkMatrix, inventoryRows, literalControllerRoutes, renderedScreens, validateAreas } from '../scripts/parity/matrix-validation.ts';

const columns = ['method', 'path', 'area', 'summary'];
const header = columns.join('\t') + '\n';
const get = 'GET\t/api/ui/clients\tapi/ui/clients\t\n';
const post = get.replace('GET', 'POST');

test('the parity inventory distinguishes HTTP verbs and checks the source summary', () => {
  const operations = inventoryRows(header + get + post, columns, 2);
  expect(operations).toHaveLength(2);
  expect(() => validateAreas(operations, { 'api/ui/clients': 2 })).not.toThrow();
  expect(() => validateAreas(operations, { 'api/ui/leads': 2 })).toThrow();
  expect(() => inventoryRows(header + get + get, columns, 2)).toThrow(/Duplicate/);
  expect(() => inventoryRows(header + get, columns, 2)).toThrow(/Expected 2/);
  expect(() => inventoryRows(header + get.trimEnd(), columns, 1)).toThrow(/Malformed/);
});

test('the Angular root redirect is a real route and cannot mask a missing route', () => {
  const routes = 'path\ttitle\r\n\t\r\napp\tPortfolio\r\n';
  expect(inventoryRows(routes, ['path', 'title'], 2)).toEqual([['', ''], ['app', 'Portfolio']]);
  expect(() => inventoryRows(routes.replace('app', ''), ['path', 'title'], 2)).toThrow(/Duplicate/);
});

test('matrix checking accepts Windows line endings but detects modified, missing and extra rows', () => {
  const expected = header + get + post;
  expect(() => checkMatrix(expected.replaceAll('\n', '\r\n'), expected)).not.toThrow();
  expect(() => checkMatrix(header + get, expected)).toThrow(/line 3/);
  expect(() => checkMatrix(expected + get, expected)).toThrow(/line 4/);
  expect(() => checkMatrix(expected.replace('GET', 'PUT'), expected)).toThrow(/line 2/);
});

test('controller-root decorators map without a phantom trailing slash', () => {
  const routes = literalControllerRoutes(`
    @Controller('api/ui/engagements/:engagementId/workflow/tasks')
    class Tasks {
      @Get() workspace() {}
      @Post('') create() {}
      @Get(':taskId/activity') activity() {}
      @Put(runtimeRoute) unsupported() {}
    }
  `);
  expect(routes).toEqual([
    'GET /api/ui/engagements/{}/workflow/tasks',
    'POST /api/ui/engagements/{}/workflow/tasks',
    'GET /api/ui/engagements/{}/workflow/tasks/{}/activity',
  ]);
});

test('a literal root controller maps only its declared methods without a doubled slash', () => {
  expect(literalControllerRoutes("@Controller('/') class Entry { @Get() root() {} @Post('save') save() {} }"))
    .toEqual(['GET /', 'POST /save']);
  expect(literalControllerRoutes("@Controller(dynamicPath) class Other { @Get() root() {} }")).toEqual([]);
});

test('period maintenance links the scoped overview and external draft state to their own suites', async () => {
  const matrix = await readFile(new URL('../docs/parity/matrix.tsv', import.meta.url), 'utf8');
  const rows = matrix.split(/\r?\n/).map(line => line.split('\t'));
  const root = '/api/ui/accounting/period-maintenance';
  const evidence = (path: string) => rows.find(row => row[2] === 'GET' && row[3] === path)?.slice(5);
  expect(evidence(root)).toEqual([
    'Review apps/api/tests/accounting-maintenance-successors-ui.integration.ts', expect.stringContaining('predecessor'),
  ]);
  expect(evidence(root + '/clients/{clientId}/state')).toEqual([
    'Review apps/api/tests/period-intake-ui.integration.ts', expect.stringContaining('DRAFT'),
  ]);
});

test('only exact passing screen routes receive render evidence', () => {
  const paths = new Set(['app', 'app/overview', 'app/clients/:id']);
  const rows = 'path\trole\tresult\napp\tpartner\tPENDING\napp/overview\tfinance\tFAIL\napp/clients/:id\tadmin\tPASS\n';
  expect([...renderedScreens(rows, paths, 3)]).toEqual([['app/clients/:id', 'admin']]);
  for (const invalid of [rows.replace(':id', '123'), rows.replace('admin', 'guest'), rows.replace('PASS', 'UNKNOWN')])
    expect(() => renderedScreens(invalid, paths, 3)).toThrow(/Invalid screen evidence/);
  expect(() => renderedScreens(rows.replace('app/overview', 'app'), paths, 3)).toThrow(/Duplicate/);
});

test('archive review and secondary copy evidence stay separate and partial', async () => {
  const matrix = await readFile(new URL('../docs/parity/matrix.tsv', import.meta.url), 'utf8');
  const rows = matrix.split(/\r?\n/).map(line => line.split('\t'));
  for (const [method, path, suite] of [
    ['POST', '/api/ui/records/archives/{id}/review', 'audit-release-archive'],
    ['GET', '/api/ui/records/archive-copies/{operationId}/verification-plan', 'admin-m365-pbc-records-copies'],
    ['GET', 'app/records/archives/:id', 'admin-m365-pbc-records-copies'],
  ]) {
    expect(rows.find(row => row[2] === method && row[3] === path)?.slice(5)).toEqual([
      `Review apps/api/tests/${suite}-ui.integration.ts`, expect.stringMatching(/^Partial: .*archive-copy-/),
    ]);
  }
});
