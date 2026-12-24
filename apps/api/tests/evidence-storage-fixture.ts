import { createServer as createHttp } from 'node:http';
import { createServer, type AddressInfo, type Server } from 'node:net';

/** The standard test text that every virus scanner reports. */
export const TEST_VIRUS = 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE';

/** Object storage and a virus scanner on this machine, for suites that file evidence. Both speak the real protocol. */
export async function evidenceStorage() {
  const stored = new Map<string, number>();
  const objects = createHttp((request, response) => {
    let size = 0;
    request.on('data', (part: Buffer) => { size += part.length; });
    request.on('end', () => {
      if (request.method === 'PUT') stored.set(request.url!.split('?', 1)[0]!, size);
      response.writeHead(200, { etag: '"stored"' }).end();
    });
  });
  const scanner = createServer(socket => {
    let received = Buffer.alloc(0);
    socket.on('data', part => {
      received = Buffer.concat([received, part]);
      // Parts carry their length first. An empty one ends the file.
      let at = received.indexOf(0) + 1;
      const file: Buffer[] = [];
      while (at > 0 && received.length >= at + 4) {
        const length = received.readUInt32BE(at);
        if (!length) return void socket.end(Buffer.concat(file).includes(TEST_VIRUS) ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
        file.push(received.subarray(at + 4, at + 4 + length));
        at += 4 + length;
      }
    });
  });
  const listen = (server: Server) => new Promise<number>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
  const [objectPort, scannerPort] = await Promise.all([listen(objects), listen(scanner)]);
  const settings: Record<string, string> = { STORAGE_PROVIDER: 'local-s3', S3_ENDPOINT: `http://127.0.0.1:${objectPort}`, S3_ACCESS_KEY: 'test', S3_SECRET_KEY: 'test',
    S3_BUCKET: 'evidence', CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(scannerPort) };
  const before = Object.keys(settings).map(name => [name, process.env[name]] as const);
  Object.assign(process.env, settings);
  return { stored, close: async () => {
    for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    objects.closeAllConnections();
    await Promise.all([objects, scanner].map(server => new Promise(done => server.close(done))));
  } };
}
