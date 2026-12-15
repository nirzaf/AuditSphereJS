import { inflateSync } from 'node:zlib';

/**
 * PNG checks for uploaded branding (source AuditDeliverableRenderer.ReadPngSize and IsRenderablePng).
 * The source decodes the image with its PDF library to prove it renders; here the file is walked chunk by
 * chunk (CRC, IHDR rules, palette, IDAT, IEND) and its image data is inflated and measured against the
 * declared size and filter bytes, so only a complete, decodable PNG passes. No image library is needed.
 */
const MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

/** Source ReadPngSize: the signature and IHDR dimensions, or null when the bytes are not a PNG. */
export function readPngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 33 || MAGIC.some((v, i) => bytes[i] !== v) ||
    bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null;
  // The source reads these as signed 32-bit integers.
  return { width: u32(bytes, 16) | 0, height: u32(bytes, 20) | 0 };
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

/** True when the bytes are a complete PNG whose image data decodes to the declared dimensions. */
export function isRenderablePng(bytes: Uint8Array): boolean {
  const size = readPngSize(bytes);
  if (!size || size.width <= 0 || size.height <= 0) return false;
  let offset = 8, header: { depth: number; color: number; interlace: number } | null = null;
  let palette = false, ended = false, afterData = false;
  const data: Uint8Array[] = [];
  while (offset < bytes.length) {
    if (ended || offset + 12 > bytes.length) return false;
    const length = u32(bytes, offset);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    const end = offset + 8 + length;
    if (length > 0x7fffffff || end + 4 > bytes.length || crc32(bytes, offset + 4, end) !== u32(bytes, end)) return false;
    const body = bytes.subarray(offset + 8, end);
    if (header === null && type !== 'IHDR') return false;
    if (type === 'IHDR') {
      if (header !== null || length !== 13) return false;
      const [depth, color, compression, filter, interlace] = [body[8], body[9], body[10], body[11], body[12]];
      if (!DEPTHS[color]?.includes(depth) || compression !== 0 || filter !== 0 || interlace > 1) return false;
      header = { depth, color, interlace };
    } else if (type === 'PLTE') {
      const entries = length / 3;
      if (palette || data.length || header!.color === 0 || header!.color === 4 || length === 0 || length % 3 !== 0 ||
        entries > 256 || (header!.color === 3 && entries > 2 ** header!.depth)) return false;
      palette = true;
    } else if (type === 'IDAT') {
      if (afterData) return false;
      data.push(body);
    } else if (type === 'IEND') {
      if (length !== 0) return false;
      ended = true;
    } else {
      if (data.length) afterData = true;
      // An unknown critical chunk cannot be decoded.
      if ((bytes[offset + 4] & 0x20) === 0) return false;
    }
    offset = end + 4;
  }
  if (!header || !ended || !data.length || (header.color === 3 && !palette)) return false;
  const bitsPerPixel = CHANNELS[header.color] * header.depth;
  const passes = header.interlace === 0 ? [[0, 0, 1, 1]] : ADAM7;
  const rows: number[] = [];
  let expected = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const w = Math.ceil((size.width - x0) / dx), h = Math.ceil((size.height - y0) / dy);
    if (w <= 0 || h <= 0) continue;
    const stride = 1 + Math.ceil((w * bitsPerPixel) / 8);
    for (let r = 0; r < h; r++) rows.push(stride);
    expected += stride * h;
  }
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(data), { maxOutputLength: expected + 1 });
  } catch {
    return false;
  }
  if (raw.length !== expected) return false;
  let at = 0;
  for (const stride of rows) {
    if (raw[at] > 4) return false;
    at += stride;
  }
  return true;
}
