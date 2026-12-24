/** A QR code (ISO/IEC 18004) as one SVG path in squares of one unit: byte mode, error correction L, versions 1 to 20, mask 0. */
const CHECK_BYTES = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28];
const BLOCKS = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8];

/** Every byte the symbol holds, the check bytes included. */
function capacity(version: number): number {
  const marks = Math.floor(version / 7) + 2;
  return Math.floor(((16 * version + 128) * version + 64 - (version > 1 ? (25 * marks - 10) * marks - 55 : 0) - (version > 6 ? 36 : 0)) / 8);
}

/** Multiplies in the field of 256 elements that the check bytes use. */
function times(a: number, b: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit--) product = (product << 1) ^ ((product >>> 7) * 0x11d) ^ (((b >>> bit) & 1) * a);
  return product;
}

function checkBytes(data: readonly number[], count: number): number[] {
  const divisor = Array.from({ length: count }, (_, i) => Number(i === count - 1));
  for (let i = 0, root = 1; i < count; i++, root = times(root, 2))
    for (let j = 0; j < count; j++) divisor[j] = times(divisor[j]!, root) ^ (divisor[j + 1] ?? 0);
  const rest = divisor.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    for (let i = 0; i < count; i++) rest[i] = rest[i]! ^ times(divisor[i]!, factor);
  }
  return rest;
}

/** The text with its length, filled up, cut into blocks with their check bytes, and interleaved. */
function codewords(text: Uint8Array, version: number): number[] {
  const total = capacity(version), blocks = BLOCKS[version]!, check = CHECK_BYTES[version]!, room = total - blocks * check;
  let bits = '0100' + text.length.toString(2).padStart(version < 10 ? 8 : 16, '0') + [...text].map(byte => byte.toString(2).padStart(8, '0')).join('');
  bits += '0'.repeat(Math.min(4, room * 8 - bits.length));
  const data = bits.match(/.{1,8}/g)!.map(byte => parseInt(byte.padEnd(8, '0'), 2));
  for (let fill = 0xec; data.length < room; fill ^= 0xec ^ 0x11) data.push(fill);

  const short = Math.floor(total / blocks) - check, longer = total % blocks, parts: number[][] = [];
  for (let block = 0; block < blocks; block++) parts.push(data.splice(0, short + Number(block >= blocks - longer)));
  const checks = parts.map(part => checkBytes(part, check));
  const interleave = (rows: number[][], length: number) => Array.from({ length }, (_, i) => rows.flatMap(row => row[i] ?? [])).flat();
  return [...interleave(parts, short + 1), ...interleave(checks, check)];
}

/** Null when the text is too long to scan well from a screen. */
export function qrCode(text: string): { size: number; path: string } | null {
  const bytes = new TextEncoder().encode(text);
  const version = BLOCKS.findIndex((blocks, v) => v > 0 && bytes.length + (v < 10 ? 2 : 3) <= capacity(v) - blocks * CHECK_BYTES[v]!);
  if (version < 1) return null;
  const size = version * 4 + 17, dark: boolean[][] = Array.from({ length: size }, () => []), last = size - 1;
  const set = (x: number, y: number, on: boolean) => { dark[y]![x] = on; };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [last - 3, 3], [3, last - 3]] as const)
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
      const ring = Math.max(Math.abs(x), Math.abs(y));
      if (cx + x >= 0 && cx + x < size && cy + y >= 0 && cy + y < size) set(cx + x, cy + y, ring !== 2 && ring !== 4);
    }
  if (version > 1) {
    const marks = Math.floor(version / 7) + 2, step = Math.floor((version * 8 + marks * 3 + 5) / (marks * 4 - 4)) * 2;
    const at = [6, ...Array.from({ length: marks - 1 }, (_, i) => last - 6 - (marks - 2 - i) * step)];
    for (const cx of at) for (const cy of at) {
      if ((cx === 6 && (cy === 6 || cy === last - 6)) || (cy === 6 && cx === last - 6)) continue;
      for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
    }
  }
  // Error correction L and mask 0, with their check bits, in two places.
  let rest = 0b01000;
  for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
  const format = ((0b01000 << 10) | rest) ^ 0x5412;
  for (let i = 0; i < 15; i++) {
    const on = ((format >>> i) & 1) === 1;
    if (i < 8) { set(8, i < 6 ? i : i + 1, on); set(last - i, 8, on); }
    else { set(i === 8 ? 7 : 14 - i, 8, on); set(8, size - 15 + i, on); }
  }
  set(8, size - 8, true);
  if (version > 6) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    for (let i = 0; i < 18; i++) {
      const on = ((((version << 12) | rest) >>> i) & 1) === 1, a = size - 11 + (i % 3), b = Math.floor(i / 3);
      set(a, b, on); set(b, a, on);
    }
  }

  const words = codewords(bytes, version);
  let bit = 0;
  for (let right = last; right > 0; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let row = 0; row < size; row++) for (const x of [right, right - 1]) {
      const y = up ? last - row : row;
      if (dark[y]![x] !== undefined) continue;
      const on = (((words[bit >>> 3] ?? 0) >>> (7 - (bit & 7))) & 1) === 1;
      set(x, y, on !== ((x + y) % 2 === 0));
      bit++;
    }
  }
  return { size, path: dark.map((row, y) => row.map((on, x) => on ? `M${x} ${y}h1v1h-1z` : '').join('')).join('') };
}
