import { expect, test } from 'bun:test';
import { summarizeLocalParity } from '../scripts/parity/local-progress.ts';

const stock = 'method\tpath\tarea\tsummary\nGET\t/a\tC01\t\nPOST\t/a\tC01\t\nGET\t/b\tC02\t\n';
const header = 'surface\tarea\tmethod\tpath\ttarget candidate\tverification\tscenario evidence\n';
const read = 'HTTP\tC01\tGET\t/a\tcontroller.ts\tReview\tPartial\n';
const write = 'HTTP\tC01\tPOST\t/a\t TBD \tReview\tUnverified\n';
const other = 'HTTP\tC02\tGET\t/b\t\tReview\tUnverified\n';
const ui = 'Angular\tC01\tGET\t/a\tview.ts\tReview\tUnverified\n';
const areas = { C01: 2, C02: 1 };
const spec = { paths: { '/a': { get: {}, post: {}, parameters: [] }, '/b': { get: {} } } };
const matrix = header + read + write + other + ui;

test('counts only real candidates on distinct original HTTP operations and ignores the Angular rows', () => {
  const result = summarizeLocalParity(stock, matrix.replaceAll('\n', '\r\n'), 3, areas, spec);
  expect(result).toEqual({
    metric: 'mapped_http_operations_only', total: 3, mapped: 1, unmapped: 2, percentage: 33.3,
    areas: [{ area: 'C01', total: 2, mapped: 1, unmapped: 1 }, { area: 'C02', total: 1, mapped: 0, unmapped: 1 }],
  });
});

test('rejects duplicate, missing, unexpected, or mislabelled HTTP rows rather than inflate progress', () => {
  expect(() => summarizeLocalParity(stock, matrix + read, 3, areas)).toThrow('Duplicate HTTP');
  expect(() => summarizeLocalParity(stock, matrix.replace(write, ''), 3, areas)).toThrow('1 missing');
  expect(() => summarizeLocalParity(stock, matrix.replace('POST\t/a', 'POST\t/c'), 3, areas)).toThrow('1 extra');
  expect(() => summarizeLocalParity(stock, matrix.replace('HTTP\tC01', 'HTTP\tC99'), 3, areas)).toThrow('Incorrect matrix area');
});

test('rejects original OpenAPI identity drift even when the operation count stays fixed', () => {
  const changed = { paths: { '/a': { get: {}, put: {} }, '/b': { get: {} } } };
  expect(() => summarizeLocalParity(stock, matrix, 3, areas, changed)).toThrow('Reference OpenAPI differs');
  expect(() => summarizeLocalParity(stock, matrix, 3, areas, { paths: { '/a': { get: null } } })).toThrow('Invalid reference OpenAPI operation');
});
