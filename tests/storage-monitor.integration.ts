import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GenericContainer, Wait } from 'testcontainers';

test('[AC-48] [OPS-04] the read-only monitor detects growth, space and inode pressure and recovery on Linux', { timeout: 90_000 }, async () => {
  const image = /^FROM (oven\/bun:[^\s]+@sha256:[a-f0-9]{64}) AS manifests/m.exec(readFileSync('Dockerfile', 'utf8'))?.[1];
  assert.ok(image);
  const path = '/private-storage-fixture';
  const container = await new GenericContainer(image)
    .withUser('1000:1000')
    .withNetworkMode('none')
    .withTmpFs({ [path]: 'rw,noexec,nosuid,nodev,size=8m,nr_inodes=64,mode=1777' })
    .withCopyFilesToContainer([{ source: 'scripts/check-storage.ts', target: '/check-storage.ts', mode: 0o444 }])
    .withEntrypoint(['sh', '-c']).withCommand(['echo ready && exec sleep 120'])
    .withWaitStrategy(Wait.forLogMessage('ready')).start();
  try {
    const observe = async (issues: string[], prior = '', extra: Record<string, string> = {}) => {
      const result = await container.exec(['bun', '--no-env-file', '/check-storage.ts'], { env: {
        STORAGE_MONITOR_PATH: path, STORAGE_MIN_AVAILABLE_BYTES: '7340032',
        STORAGE_MAX_SAMPLE_AGE_SECONDS: '90', STORAGE_MAX_GROWTH_BYTES_PER_HOUR: '1048576',
        STORAGE_PREVIOUS_REPORT: prior, ...extra,
      } });
      assert.equal(result.stderr, '');
      assert.equal(result.exitCode, issues.length ? 1 : 0);
      assert.ok(!result.stdout.includes(path));
      const report = JSON.parse(result.stdout);
      assert.deepEqual(report.issues, issues);
      assert.equal(report.status, issues.length ? 'alert' : 'ok');
      return { report, output: result.stdout.trim() };
    };
    const first = await observe(['STORAGE_BASELINE_MISSING']);
    assert.equal(first.report.sample.capacityBytes, '8388608');
    const limits = { STORAGE_MIN_FREE_INODES: first.report.sample.freeInodes };
    const steady = await observe([], first.output, limits);
    assert.equal(steady.report.growth.deltaBytes, '0');
    const file = path + '/synthetic';
    assert.equal((await container.exec(['dd', 'if=/dev/zero', 'of=' + file, 'bs=1048576', 'count=2'])).exitCode, 0);
    const full = await observe(['STORAGE_SPACE_LOW', 'STORAGE_INODES_LOW', 'STORAGE_GROWTH_HIGH'], steady.output, limits);
    assert.equal(full.report.growth.deltaBytes, '2097152');
    assert.equal(full.report.sample.availableBytes, '6291456');
    // Feed a previous report from a smaller capacity for the same target. Keep the actual mount unchanged.
    const oldCapacity = JSON.stringify({ ...steady.report, sample: { ...steady.report.sample,
      capacityBytes: '7340032', availableBytes: '7340032' } });
    const changed = await observe(['STORAGE_SPACE_LOW', 'STORAGE_INODES_LOW', 'STORAGE_CAPACITY_CHANGED'], oldCapacity, limits);
    assert.equal(changed.report.growth, null);
    assert.equal(changed.report.sample.capacityBytes, '8388608');
    assert.deepEqual((await container.exec(['ls', '-A', path])).stdout.trim(), 'synthetic');
    assert.equal((await container.exec(['rm', file])).exitCode, 0);
    const recovered = await observe([], full.output, limits);
    assert.equal(recovered.report.growth.deltaBytes, '-2097152');
    await observe(['STORAGE_UNAVAILABLE'], recovered.output, { STORAGE_MONITOR_PATH: path + '/absent' });
  } finally {
    await container.stop();
  }
});
