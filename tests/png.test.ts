import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { isRenderablePng, readPngSize } from '../packages/server/src/platform/png.js';

const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (bytes: Buffer) => { let c = 0xffffffff; for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'ascii');
  const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, sum]);
}
function png(width: number, height: number, options: { color?: number; depth?: number; interlace?: number; palette?: number; raw?: Buffer; extra?: Buffer[] } = {}): Buffer {
  const { color = 6, depth = 8, interlace = 0 } = options;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color]!;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = depth; ihdr[9] = color; ihdr[12] = interlace;
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  let size = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const w = Math.ceil((width - x0) / dx), h = Math.ceil((height - y0) / dy);
    if (w > 0 && h > 0) size += h * (1 + Math.ceil((w * channels * depth) / 8));
  }
  const raw = options.raw ?? Buffer.alloc(size);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    ...(options.palette ? [chunk('PLTE', Buffer.alloc(options.palette * 3))] : []), ...(options.extra ?? []),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('a complete PNG of any standard colour type and interlace decodes', () => {
  assert.deepEqual(readPngSize(png(40, 20)), { width: 40, height: 20 });
  for (const image of [png(40, 20), png(17, 33, { interlace: 1 }), png(16, 16, { color: 3, depth: 4, palette: 16 }),
    png(30, 18, { color: 0, depth: 1 }), png(19, 23, { color: 2, depth: 16, interlace: 1 }), png(20, 20, { color: 4 }),
    png(20, 20, { extra: [chunk('tEXt', Buffer.from('Title\0Logo'))] })]) assert.equal(isRenderablePng(image), true);
});

test('a damaged or incomplete PNG is refused', () => {
  const good = png(40, 20);
  const badCrc = Buffer.from(good); badCrc[badCrc.length - 20] ^= 0xff;
  assert.equal(readPngSize(Buffer.from('not a png image, just text padded out')), null);
  [
    badCrc, good.subarray(0, good.length - 12), png(40, 20, { raw: Buffer.alloc(10) }), png(40, 20, { raw: Buffer.alloc(20 * 161 + 5) }),
    png(40, 20, { raw: Buffer.alloc(20 * 161, 9) }), png(16, 16, { color: 3, depth: 8 }), png(16, 16, { color: 2, depth: 4 }),
    png(16, 16, { color: 3, depth: 1, palette: 3 }), png(16, 16, { color: 0, palette: 2 }), png(0, 16),
    png(20, 20, { extra: [chunk('AbCD', Buffer.alloc(1))] }), Buffer.concat([good, chunk('tEXt', Buffer.from('a\0b'))]),
  ].forEach((image, i) => assert.equal(isRenderablePng(image), false, `case ${i}`));
});
