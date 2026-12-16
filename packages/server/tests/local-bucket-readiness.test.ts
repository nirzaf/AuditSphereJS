import { expect, test } from 'bun:test';
import { localBucketReadiness } from '../src/platform/local-bucket-readiness.js';

const http = (httpStatusCode: number, name = 'S3Error') => Object.assign(new Error(name), { name, $metadata: { httpStatusCode } });

test('concurrent cold writers wait for one bucket creation and confirmed visibility', async () => {
  let heads = 0, creates = 0;
  const waits: number[] = [];
  const ready = localBucketReadiness({
    head: async () => { if (++heads < 3) throw http(404); },
    create: async () => { creates++; },
  }, async ms => { waits.push(ms); });
  const calls = [ready(), ready(), ready()];
  expect(calls[0]).toBe(calls[1]);
  expect(calls[1]).toBe(calls[2]);
  await Promise.all(calls);
  expect({ heads, creates, waits }).toEqual({ heads: 3, creates: 1, waits: [50] });
  await ready();
  expect({ heads, creates }).toEqual({ heads: 4, creates: 1 });
});

test('owned bucket conflicts still require a successful HEAD; other conflicts fail closed', async () => {
  let calls = 0;
  const fromOtherProcess = localBucketReadiness({
    head: async () => { if (++calls < 2) throw http(404); },
    create: async () => { throw http(409, 'BucketAlreadyOwnedByYou'); },
  });
  await fromOtherProcess();
  expect(calls).toBe(2);
  const differentOwner = http(409, 'BucketAlreadyExists');
  const refused = localBucketReadiness({
    head: async () => { throw http(404); },
    create: async () => { throw differentOwner; },
  });
  await expect(refused()).rejects.toBe(differentOwner);
});

test('access errors fail fast, and an exhausted visibility check does not poison the next call', async () => {
  let creates = 0, allowed = false;
  const blocked = http(403, 'AccessDenied');
  const missing = http(404, 'NoSuchBucket');
  const seen: number[] = [];
  const readiness = localBucketReadiness({
    head: async () => { if (!allowed) throw blocked; if (creates === 0 || seen.length < 4) throw missing; },
    create: async () => { creates++; },
  }, async ms => { seen.push(ms); });
  await expect(readiness()).rejects.toBe(blocked);
  expect(creates).toBe(0);
  allowed = true;
  await readiness();
  expect(seen).toEqual([50, 100, 200, 400]);
  expect(creates).toBe(1);
  let visible = false;
  const exhausted = localBucketReadiness({
    head: async () => { if (!visible) throw missing; },
    create: async () => {},
  }, async () => {});
  await expect(exhausted()).rejects.toBe(missing);
  visible = true;
  await exhausted();
});
