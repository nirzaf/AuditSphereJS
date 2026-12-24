import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { singleFile } from '../../../packages/server/src/platform/single-file-upload.js';

describe('single file upload', () => {
  const app = Fastify();
  before(async () => {
    await app.register(multipart);
    app.put('/upload', async request => {
      const part = await singleFile(request as never, 8, 'A single file is required.');
      let size = 0;
      for await (const chunk of part.file) size += chunk.length;
      return { filename: part.filename, size, truncated: part.file.truncated };
    });
    await app.ready();
  });
  after(() => app.close());
  const send = (type: string, payload: string) => app.inject({ method: 'PUT', url: '/upload', headers: { 'content-type': type }, payload });
  const form = 'multipart/form-data; boundary=x';
  const file = (content: string) => `--x\r\ncontent-disposition: form-data; name="file"; filename="a.txt"\r\n\r\n${content}\r\n--x--\r\n`;

  it('returns the file, cut off at the limit', async () => {
    assert.deepEqual((await send(form, file('abc'))).json(), { filename: 'a.txt', size: 3, truncated: false });
    assert.deepEqual((await send(form, file('123456789'))).json(), { filename: 'a.txt', size: 8, truncated: true });
  });

  it('answers 400 to a body that is no form, a form without a file and a broken form', async () => {
    for (const [type, payload] of [
      ['application/json', '{}'],
      [form, '--x--\r\n'],
      [form, '--x\r\ncontent-disposition: form-data; name="note"\r\n\r\ntext\r\n--x--\r\n'],
      ['multipart/form-data', file('abc')],
    ] as const) {
      const response = await send(type, payload);
      assert.equal(response.statusCode, 400, `${type} ${payload}: ${response.body}`);
      assert.equal(response.json().message, 'A single file is required.');
    }
  });
});
