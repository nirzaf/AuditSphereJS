import { describe, it, expect, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { GraphStorage, configuredGraphStorage, decodeGraphReference } from '../packages/server/src/platform/graph-storage.js';
import { runWithCorrelationId } from '../packages/server/src/platform/observability/correlation.js';

const config = { tenantId: 'tenant', clientId: 'client', clientSecret: 'secret' };
const evidence = { driveId: 'sp', folderId: 'evidence' };
const reference = (fields: Record<string, unknown>) => 'graph:' + Buffer.from(JSON.stringify(fields)).toString('base64url');

describe('Graph evidence storage', () => {
  it('downloads the current version only with unchanged identity and rejects races or historical fallback', async () => {
    let currentEtag = 'v1';
    let latestId = '1.0';
    let raceAfterDownload = false;
    let currentDownloads = 0;
    const request = (async (url, init) => {
      const target = String(url);
      if (target.includes('/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
      if (init?.method === 'PUT') return Response.json({ id: 'file', eTag: 'v1' });
      if (target.includes('/versions?')) return Response.json({ value: [{ id: latestId, size: 5 }] });
      if (target.endsWith('/versions/1.0')) return Response.json({ id: '1.0', size: 5 });
      if (target.endsWith('/versions/1.0/content')) return Response.json({ error: { code: 'invalidRequest' } }, { status: 400 });
      if (target.includes('/items/file?$select=')) return Response.json({ id: 'file', eTag: currentEtag, size: 5 });
      if (target.endsWith('/items/file/content')) {
        currentDownloads++;
        if (raceAfterDownload) currentEtag = 'v2';
        return new Response('bytes');
      }
      throw new Error('Unexpected request');
    }) as typeof fetch;
    const storage = new GraphStorage(config, request);
    const ref = await storage.put(evidence, 'current.txt', Buffer.from('bytes'));
    expect((await storage.get(evidence, ref)).toString()).toBe('bytes');
    currentEtag = 'v2';
    await expect(storage.get(evidence, ref)).rejects.toThrow('Current evidence identity changed');
    expect(currentDownloads).toBe(2);
    currentEtag = 'v1'; latestId = '2.0';
    await expect(storage.get(evidence, ref)).rejects.toThrow('Historical evidence version');
    expect(currentDownloads).toBe(2);
    latestId = '1.0'; raceAfterDownload = true;
    await expect(storage.get(evidence, ref)).rejects.toThrow('Current evidence identity changed');
  });
  it('writes into the bound client repository using the immutable provider version', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const request = (async (url, init) => {
      const target = String(url);
      calls.push({ url: target, init });
      if (target.includes('/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
      if (init?.method === 'PUT') return Response.json({ id: 'file', eTag: 'v1' });
      if (target.includes('/versions?')) return Response.json({ value: [{ id: '1.0', size: 5 }] });
      if (target.endsWith('/versions/1.0')) return Response.json({ id: '1.0', size: 5 });
      if (target.endsWith('/versions/1.0/content')) return new Response(null, { status: 302, headers: { location: 'https://tenant.sharepoint.com/download' } });
      if (target === 'https://tenant.sharepoint.com/download') return new Response('bytes');
      return Response.json({});
    }) as typeof fetch;
    const storage = new GraphStorage(config, request);
    const ref = await runWithCorrelationId('graph-correlation-041', () => storage.put(evidence, 'unique.pdf', Buffer.from('bytes')));
    expect(calls.some((call) => call.url.includes('/drives/sp/items/evidence:/unique.pdf:/content'))).toBe(true);
    const decoded = decodeGraphReference(ref);
    expect(decoded.repositoryFolderId).toBe(evidence.folderId);
    expect(decoded.versionId).toBe('1.0');
    expect(decoded.eTag).toBe('v1');
    expect(calls.find((call) => call.url.includes('/versions?'))?.url).not.toContain('eTag');
    expect(decoded.sizeBytes).toBe(5);
    expect((await runWithCorrelationId('graph-correlation-041', () => storage.get(evidence, ref))).toString()).toBe('bytes');
    expect(calls.some((call) => call.url.endsWith('/versions/1.0/content'))).toBe(true);
    expect(calls.filter((call) => call.url.includes('/token'))).toHaveLength(1);
    const graphCalls = calls.filter(call => call.url.startsWith('https://graph.microsoft.com/') || call.url.includes('login.microsoftonline.com'));
    expect(graphCalls.length).toBeGreaterThan(0);
    expect(graphCalls.every(call => new Headers(call.init?.headers).get('client-request-id') === 'graph-correlation-041')).toBe(true);
    // The preauthenticated download URL authenticates itself; no bearer token is forwarded.
    expect(calls.find((call) => call.url === 'https://tenant.sharepoint.com/download')?.init?.headers).toBeUndefined();
  });

  it('streams a staged file to Graph with a fixed length and verifies its exact version bytes', async () => {
    const payload = Buffer.from('%PDF-1.7\nstreamed-evidence');
    let uploaded = Buffer.alloc(0);
    let recycled = false;
    const request = (async (url, init) => {
      const target = String(url);
      if (target.includes('/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
      if (init?.method === 'DELETE') {
        expect(new Headers(init.headers).get('If-Match')).toBe('v1');
        recycled = true;
        return new Response(null, { status: 204 });
      }
      if (init?.method === 'PUT') {
        const headers = new Headers(init.headers);
        expect(headers.get('Content-Length')).toBe(String(payload.byteLength));
        expect(headers.get('Content-Type')).toBe('application/pdf');
        expect((init as RequestInit & { duplex?: string }).duplex).toBe('half');
        expect(init.body).toBeInstanceOf(ReadableStream);
        uploaded = Buffer.from(await new Response(init.body).arrayBuffer());
        return Response.json({ id: 'streamed-file', eTag: 'v1' });
      }
      if (target.includes('/versions?')) return Response.json({ value: [{ id: '1.0', size: uploaded.byteLength }] });
      if (target.endsWith('/versions/1.0')) return Response.json({ id: '1.0', size: uploaded.byteLength });
      if (target.endsWith('/versions/1.0/content')) return new Response(null, { status: 302, headers: { location: 'https://tenant.sharepoint.com/streamed-download' } });
      if (target === 'https://tenant.sharepoint.com/streamed-download') return new Response(new Uint8Array(uploaded));
      throw new Error(`Unexpected Graph request: ${target}`);
    }) as typeof fetch;
    const storage = new GraphStorage(config, request);
    const ref = await storage.putStream(evidence, 'streamed.pdf', Readable.from([payload.subarray(0, 8), payload.subarray(8)]), payload.byteLength, createHash('sha256').update(payload).digest('hex'), 'application/pdf');

    expect(uploaded).toEqual(payload);
    expect(decodeGraphReference(ref)).toMatchObject({ repositoryFolderId: evidence.folderId, sizeBytes: payload.byteLength });
    await storage.deleteStaged(evidence, ref);
    expect(recycled).toBe(true);
  });

  it('recycles an unreferenced Graph stage by generated name only after folder and digest checks', async () => {
    const payload = Buffer.from('%PDF-1.7\nunreferenced-stage');
    let deleteCount = 0;
    const request = (async (url, init) => {
      const target = new URL(String(url));
      if (target.hostname === 'login.microsoftonline.com') return Response.json({ access_token: 'token', expires_in: 3600 });
      if (init?.method === 'DELETE') { deleteCount++; return new Response(null, { status: 204 }); }
      if (target.pathname.includes('/items/evidence:/engagement_random.pdf')) return Response.json({ id: 'orphan', name: 'engagement_random.pdf', eTag: 'v1', size: payload.byteLength, parentReference: { id: evidence.folderId } });
      if (target.pathname.endsWith('/versions')) return Response.json({ value: [{ id: '1.0' }] });
      if (target.pathname.endsWith('/versions/1.0')) return Response.json({ id: '1.0', size: payload.byteLength });
      if (target.pathname.endsWith('/versions/1.0/content')) return new Response(null, { status: 302, headers: { location: 'https://tenant.sharepoint.com/orphan-download' } });
      if (target.hostname === 'tenant.sharepoint.com') return new Response(new Uint8Array(payload));
      throw new Error(`Unexpected Graph request: ${target}`);
    }) as typeof fetch;
    const storage = new GraphStorage(config, request);
    await storage.deleteStagedByName(evidence, 'engagement_random.pdf', createHash('sha256').update(payload).digest('hex'));

    expect(deleteCount).toBe(1);
    await expect(storage.deleteStagedByName(evidence, 'engagement_random.pdf', '0'.repeat(64))).rejects.toThrow('SHA-256');
    expect(deleteCount).toBe(1);
  });

  it('keeps an accepted version readable after the current item changes, and rejects substitution', async () => {
    let versionSize = 5;
    let content = 'bytes';
    const request = (async (url, init) => {
      const target = String(url);
      if (target.includes('/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
      if (init?.method === 'PUT') return Response.json({ id: 'file', eTag: 'v9' });
      if (target.includes('/versions?')) return Response.json({ value: [{ id: '1.0', size: 5 }] });
      if (target.endsWith('/versions/1.0')) return Response.json({ id: '1.0', size: versionSize });
      if (target.endsWith('/versions/1.0/content')) return new Response(content);
      return Response.json({});
    }) as typeof fetch;
    const storage = new GraphStorage(config, request);
    const ref = await storage.put(evidence, 'evidence.csv', Buffer.from('bytes'));
    expect(decodeGraphReference(ref).eTag).toBe('v9');
    versionSize = 6;
    await expect(storage.get(evidence, ref)).rejects.toThrow('changed outside');
    versionSize = 5;
    content = 'yyyyy';
    await expect(storage.get(evidence, ref)).rejects.toThrow('SHA-256');
    // A same-size external edit that wins the lookup race must fail at put,
    // before a successful reference can enter the application's database.
    await expect(storage.put(evidence, 'raced.csv', Buffer.from('bytes'))).rejects.toThrow('SHA-256');
  });

  it('rejects a foreign repository, an incomplete reference and an upload without a version identity', async () => {
    expect(() => configuredGraphStorage({})).toThrow('M365_TENANT_ID');
    expect(() => decodeGraphReference(reference({ driveId: 'other', itemId: 'x', versionId: '1', eTag: 'v', sha256: '0'.repeat(64), sizeBytes: 1 }))).not.toThrow();
    expect(() => decodeGraphReference('graph:' + Buffer.from('{}').toString('base64url'))).toThrow('Invalid Graph object identity');
    const storage = new GraphStorage(config, (async (url, init) => {
      const target = String(url);
      if (target.includes('/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
      if (init?.method === 'PUT') return Response.json({ id: 'file', eTag: 'v1' });
      if (target.includes('/versions?')) return Response.json({ value: [] });
      return Response.json({});
    }) as typeof fetch);
    await expect(storage.put(evidence, '../evil.pdf', Buffer.from('bytes'))).rejects.toThrow('Invalid storage filename');
    await expect(storage.put(evidence, 'unique.pdf', Buffer.from('bytes'))).rejects.toThrow('no matching immutable version identity');
    const foreign = reference({ driveId: 'other', itemId: 'x', versionId: '1', eTag: 'v', sha256: '0'.repeat(64), sizeBytes: 1 });
    await expect(storage.get(evidence, foreign)).rejects.toThrow('does not belong to this client repository');

    const foreignFolder = reference({ driveId: evidence.driveId, repositoryFolderId: 'another-client-folder', itemId: 'x', versionId: '1', eTag: 'v', sha256: '0'.repeat(64), sizeBytes: 1 });
    const noNetworkStorage = new GraphStorage(config, (async () => { throw new Error('A repository mismatch must be rejected before Graph access'); }) as typeof fetch);
    await expect(noNetworkStorage.get(evidence, foreignFolder)).rejects.toThrow('does not belong to this client repository folder');
  });

  it('requests a fresh token after the cached access token enters its expiry window', async () => {
    const now = 1_800_000_000_000;
    const systemClock = spyOn(Date, 'now').mockReturnValue(now);
    let tokenRequests = 0;
    const request = (async (url) => {
      if (String(url).includes('/token')) {
        tokenRequests++;
        return Response.json({ access_token: `token-${tokenRequests}`, expires_in: 120 });
      }
      return Response.json({ error: 'forbidden' }, { status: 403 });
    }) as typeof fetch;
    const storage = new GraphStorage(config, request);
    const ref = reference({ driveId: 'sp', repositoryFolderId: 'evidence', itemId: 'file', versionId: 'v1', eTag: 'v1', sha256: 'a'.repeat(64), sizeBytes: 1 });

    try {
      await expect(storage.get(evidence, ref)).rejects.toThrow('Graph version metadata failed (403)');
      systemClock.mockReturnValue(now + 61_000);
      await expect(storage.get(evidence, ref)).rejects.toThrow('Graph version metadata failed (403)');
      expect(tokenRequests).toBe(2);
    } finally {
      systemClock.mockRestore();
    }
  });

  it('fails closed on revoked or missing consent without exposing OAuth response details', async () => {
    const request = (async () => Response.json({ error: 'invalid_grant', error_description: 'private acceptance credential detail' }, { status: 400 })) as typeof fetch;
    const storage = new GraphStorage(config, request);

    await expect(storage.put(evidence, 'consent-check.txt', Buffer.from('synthetic'))).rejects.toThrow('Graph authentication failed (400)');
    await expect(storage.put(evidence, 'consent-check.txt', Buffer.from('synthetic'))).rejects.not.toThrow('private acceptance credential detail');
  });

  it('surfaces Graph throttling without retrying the operation automatically', async () => {
    let graphRequests = 0;
    const request = (async (url) => {
      if (String(url).includes('/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
      graphRequests++;
      return Response.json({ error: { code: 'tooManyRequests' } }, { status: 429, headers: { 'Retry-After': '1' } });
    }) as typeof fetch;
    const storage = new GraphStorage(config, request);
    const ref = reference({ driveId: 'sp', repositoryFolderId: 'evidence', itemId: 'file', versionId: 'v1', eTag: 'v1', sha256: 'a'.repeat(64), sizeBytes: 1 });

    await expect(storage.get(evidence, ref)).rejects.toThrow('Graph version metadata failed (429)');
    expect(graphRequests).toBe(1);
  });

  it('does not replay an upload after a transport failure leaves the provider outcome unknown', async () => {
    let uploadRequests = 0;
    const request = (async (url, init) => {
      if (String(url).includes('/token')) return Response.json({ access_token: 'token', expires_in: 3600 });
      if (init?.method === 'PUT') {
        uploadRequests++;
        throw new Error('synthetic connection closed after request dispatch');
      }
      throw new Error('Unexpected request');
    }) as typeof fetch;
    const storage = new GraphStorage(config, request);

    await expect(storage.put(evidence, 'unknown-outcome.txt', Buffer.from('synthetic'))).rejects.toThrow('synthetic connection closed after request dispatch');
    expect(uploadRequests).toBe(1);
  });
});
