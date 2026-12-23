import { randomBytes } from 'node:crypto';

let lastMillis = 0;
let sequence = 0;
/** A time-ordered UUID (version 7), as the source's Guid.CreateVersion7, so ids sort in creation order. */
export function uuidv7(): string {
  const now = Date.now();
  if (now > lastMillis) { lastMillis = now; sequence = randomBytes(2).readUInt16BE(0) & 0x7ff; } else sequence = (sequence + 1) & 0xfff;
  const bytes = randomBytes(16);
  bytes.writeUIntBE(lastMillis, 0, 6);
  bytes[6] = 0x70 | (sequence >> 8);
  bytes[7] = sequence & 0xff;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
