import { Queue, Worker, QueueEvents } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';

assert.ok(process.env.REDIS_URL && process.env.DATABASE_URL, 'Set up local fixtures first');
const redis = new URL(process.env.REDIS_URL);
if (
  [redis, new URL(process.env.DATABASE_URL)].some((u) => u.hostname !== '127.0.0.1') ||
  process.env.NODE_ENV === 'production'
)
  throw Error('Benchmark requires disposable loopback services');
const connection = { host: redis.hostname, port: Number(redis.port || 6379) };
const name = 'bench-' + randomUUID();
// This queue contains only this run's synthetic messages. Retain results until receipt.
const queue = new Queue(name, { connection });
const events = new QueueEvents(name, { connection });
const worker = new Worker<{ value: number }, number>(name, async (job) => job.data.value + 1, { connection });
function summary(times: number[]) {
  const sorted = times.slice().sort((a, b) => a - b);
  return Object.fromEntries(
    [50, 95, 99].map((p) => ['p' + p, Number(sorted[Math.ceil((times.length * p) / 100) - 1].toFixed(3))]),
  );
}
try {
  await Promise.all([events.waitUntilReady(), worker.waitUntilReady()]);
  const times: number[] = [];
  for (let i = 0; i < 105; i++) {
    const start = performance.now();
    const job = await queue.add('add', { value: i });
    assert.equal(await job.waitUntilFinished(events, 10000), i + 1);
    if (i >= 5) times.push(performance.now() - start);
  }
  console.log(JSON.stringify({ jobMs: summary(times) }));
} finally {
  await worker.close();
  await events.close();
  await queue.obliterate();
  await queue.close();
}
// 170 requests per fresh process stay below the application rate limit.
for (let round = 0; round < 3; round++) {
  const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = server.port;
  server.stop(true);
  const url = 'http://127.0.0.1:' + port + '/health/';
  const start = performance.now();
  const api = Bun.spawn([process.execPath, 'apps/api/dist/main.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  try {
    for (;;) {
      if (api.exitCode !== null || performance.now() - start > 30000) throw Error('API startup failed');
      const response = await fetch(url + 'ready').catch(() => null);
      if (response) {
        await response.text();
        if (response.ok) break;
      }
      await Bun.sleep(20);
    }
    const startupMs = Math.round(performance.now() - start);
    const times: number[] = [];
    async function request() {
      const t = performance.now();
      const res = await fetch(url + 'live');
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { status: string }).status, 'ok');
      times.push(performance.now() - t);
    }
    for (let i = 0; i < 10; i++) await request();
    times.length = 0;
    const t = performance.now();
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let i = 0; i < 40; i++) await request();
      }),
    );
    const rps = Math.round((times.length * 1000) / (performance.now() - t));
    const rssKiB = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(api.pid)], { encoding: 'utf8' }).trim());
    console.log(JSON.stringify({ startupMs, rssKiB, rps, ms: summary(times) }));
  } finally {
    api.kill('SIGTERM');
    await api.exited;
  }
}
