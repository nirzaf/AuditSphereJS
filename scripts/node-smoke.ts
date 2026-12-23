/**
 * Node fallback check. Bun stays the production runtime; this proves the compiled API and worker still run on the Node
 * version in .node-version. Run it with Bun after `build:server`, against migrated and seeded local services:
 *   bun scripts/node-smoke.ts
 * `AUDITSPHERE_NODE_BIN` names the Node binary when `node` on PATH is not the pinned one.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { db } from '@auditsphere/server';

const engagementId = '00000000-0000-4000-8000-000000000002'; // prisma/seed.ts
const node = process.env['AUDITSPHERE_NODE_BIN'] ?? 'node';
const pinned = readFileSync('.node-version', 'utf8').trim();
const probe = spawnSync(node, ['-p', 'process.versions.node + " " + (process.versions.bun ?? "node")'], { encoding: 'utf8' });
assert.equal(probe.stdout?.trim(), `${pinned} node`, `Node ${pinned} is required; set AUDITSPHERE_NODE_BIN`);
const token = process.env['DEV_AUTH_TOKEN'];
assert.ok(token && process.env['DEV_AUTH_ENABLED'] === 'true', 'Run `bun --bun run setup:local` first');

const checks: string[] = [];
type Service = { name: string; child: ChildProcess; log: () => string; exit: Promise<string> };
function start(name: string, entry: string): Service {
  const child = spawn(node, [entry], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout!.on('data', chunk => { output += chunk; });
  child.stderr!.on('data', chunk => { output += chunk; });
  const exit = new Promise<string>(resolve => child.once('exit', (code, signal) => resolve(signal ?? `code ${code}`)));
  return { name, child, log: () => output, exit };
}

async function until<T>(what: string, probe: () => Promise<T | undefined>, milliseconds = 30_000): Promise<T> {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    for (const service of services) assert.equal(service.child.exitCode, null, `${service.name} stopped while waiting for ${what}`);
    const found = await probe().catch(() => undefined);
    if (found !== undefined) return found;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const origin = `http://127.0.0.1:${process.env['PORT'] ?? 3000}`;
const imports = `${origin}/api/v1/engagements/${engagementId}/imports`;
const authorization = { authorization: `Bearer ${token}` };
const services: Service[] = [];
try {
  services.push(start('api', 'apps/api/dist/main.js'), start('worker', 'apps/worker/dist/main.js'));
  const [api, worker] = services as [Service, Service];
  await until('API readiness', async () => ((await fetch(`${origin}/health/ready`)).ok ? true : undefined));
  await until('worker start', async () => (worker.log().includes('metrics.listener_ready') ? true : undefined));
  checks.push('API ready and worker started');

  assert.equal((await fetch(imports)).status, 401);
  assert.equal((await fetch(imports, { headers: authorization })).status, 200);
  checks.push('authenticated read, and refusal without credentials');

  const csv = `code,name,current,prior\n1000,Cash ${randomUUID()},100.00,80.00\n2000,Equity,-100.00,-80.00\n`;
  const created = await fetch(imports, { method: 'POST', headers: { ...authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ filename: 'node-smoke.csv', csv }) });
  assert.equal(created.status, 201, await created.clone().text());
  const { id, status } = await created.json() as { id: string; status: string };
  assert.equal(status, 'QUEUED');
  const audited = await db.auditEvent.count({ where: { engagementId, action: 'TB_UPLOADED', payload: { path: ['importId'], equals: id } } });
  assert.equal(audited, 1);
  checks.push('transactional write with its audit event');

  const parsed = await until('the queued import', async () => {
    const list = await (await fetch(`${imports}?limit=50`, { headers: authorization })).json() as Array<{ id: string; status: string; rowCount: number }>;
    const row = list.find(entry => entry.id === id);
    return row && row.status !== 'QUEUED' && row.status !== 'PARSING' ? row : undefined;
  });
  assert.deepEqual([parsed.status, parsed.rowCount], ['MAPPING_REQUIRED', 2]);
  checks.push('queued job processed by the worker');

  // Image evidence has no Node decoder: it must be refused with a clear reason, while PDF inspection still works.
  const inspection = spawnSync(node, ['--input-type=module', '-e', `
    const { inspectReadability } = await import('./packages/server/dist/platform/pdf-readability.js');
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    await inspectReadability(png, 'png').then(value => console.log('accepted ' + value), error => console.log(error.message));
  `], { encoding: 'utf8', timeout: 30_000 });
  assert.match(inspection.stdout, /cannot be validated on this runtime/, inspection.stderr);
  checks.push('image evidence fails closed with a clear error');

  for (const service of [worker, api]) {
    service.child.kill('SIGTERM');
    const ended = await Promise.race([service.exit, new Promise<string>(resolve => setTimeout(() => resolve('timeout'), 20_000))]);
    assert.ok(ended === 'SIGTERM' || ended === 'code 0', `${service.name} did not shut down cleanly: ${ended}`);
    assert.doesNotMatch(service.log(), /shutdown failed|UnhandledPromiseRejection|uncaughtException/i);
  }
  checks.push('graceful shutdown on SIGTERM');
  console.log(JSON.stringify({ node: pinned, checks }, null, 2));
} finally {
  for (const service of services) {
    if (service.child.exitCode === null && service.child.signalCode === null) service.child.kill('SIGKILL');
    writeFileSync(`node-${service.name}.log`, service.log());
  }
  await db.$disconnect();
}
