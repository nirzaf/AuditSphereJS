/**
 * Source AcceptanceEvidenceFile ".doc" rule over a Compound File Binary container: no VBA or macro storage,
 * no storage other than an empty ObjectPool, a WordDocument stream with the Word FIB magic that is not a
 * template, and a non-empty table stream. Every offset is bounds-checked and malformed input fails closed.
 */
const SIGNATURE = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const END = 0xfffffffe, FREE = 0xffffffff, FAT_SECTOR = 0xfffffffd, DIFAT_SECTOR = 0xfffffffc, NONE = 0xffffffff;
const MAX_ENTRIES = 1024;

class Malformed extends Error {}
const fail = (): never => { throw new Malformed(); };

type Entry = { name: string; type: number; child: number; start: number; size: number };

export function isSafeWordBinary(bytes: Buffer): boolean {
  try {
    return inspect(bytes);
  } catch {
    return false;
  }
}

function inspect(bytes: Buffer): boolean {
  if (bytes.length < 512 || !bytes.subarray(0, 8).equals(SIGNATURE)) return false;
  const major = bytes.readUInt16LE(0x1a), shift = bytes.readUInt16LE(0x1e), miniShift = bytes.readUInt16LE(0x20);
  if (bytes.readUInt16LE(0x1c) !== 0xfffe || !((major === 3 && shift === 9) || (major === 4 && shift === 12)) || miniShift !== 6)
    return false;
  const sectorSize = 1 << shift;
  const sectorCount = Math.floor((bytes.length - sectorSize) / sectorSize);
  const sector = (id: number) => {
    if (id >= sectorCount) fail();
    const at = sectorSize * (id + 1);
    return bytes.subarray(at, at + sectorSize);
  };
  const fatSectors = bytes.readUInt32LE(0x2c), firstDirectory = bytes.readUInt32LE(0x30);
  const cutoff = bytes.readUInt32LE(0x38), firstMiniFat = bytes.readUInt32LE(0x3c), miniFatSectors = bytes.readUInt32LE(0x40);
  let difatNext = bytes.readUInt32LE(0x44);
  const difatSectors = bytes.readUInt32LE(0x48);
  if (cutoff !== 4096 || fatSectors > sectorCount || difatSectors > sectorCount || miniFatSectors > sectorCount) return false;

  const fatIds: number[] = [];
  for (let i = 0; i < 109 && fatIds.length < fatSectors; i++) fatIds.push(bytes.readUInt32LE(0x4c + i * 4));
  for (let visited = 0; fatIds.length < fatSectors; visited++) {
    if (visited >= difatSectors || difatNext === END || difatNext === FREE) fail();
    const block = sector(difatNext);
    for (let i = 0; i < sectorSize / 4 - 1 && fatIds.length < fatSectors; i++) fatIds.push(block.readUInt32LE(i * 4));
    difatNext = block.readUInt32LE(sectorSize - 4);
  }
  const fat: number[] = [];
  for (const id of fatIds) {
    const block = sector(id);
    for (let i = 0; i < sectorSize; i += 4) fat.push(block.readUInt32LE(i));
  }
  const chain = (start: number, table: number[], limit: number) => {
    const ids: number[] = [];
    const seen = new Set<number>();
    for (let id = start; id !== END; id = table[id] ?? fail()) {
      if (id === FREE || id === FAT_SECTOR || id === DIFAT_SECTOR || seen.has(id) || ids.length >= limit) fail();
      seen.add(id);
      ids.push(id);
    }
    return ids;
  };
  const read = (start: number, table: number[], unit: number, source: (id: number) => Buffer, size: number) => {
    if (size === 0) return Buffer.alloc(0);
    const ids = chain(start, table, Math.ceil(size / unit) + 1);
    if (ids.length * unit < size) fail();
    return Buffer.concat(ids.map(source)).subarray(0, size);
  };

  const directory = Buffer.concat(chain(firstDirectory, fat, sectorCount).map(sector));
  const entries: Entry[] = [];
  for (let at = 0; at + 128 <= directory.length; at += 128) {
    const nameLength = directory.readUInt16LE(at + 0x40);
    if (nameLength > 64 || nameLength % 2) fail();
    const name = directory.toString('utf16le', at, at + Math.max(0, nameLength - 2));
    const type = directory[at + 0x42]!;
    if (![0, 1, 2, 5].includes(type)) fail();
    // Version 3 files leave the high size word unspecified; version 4 must not exceed 32 bits here.
    if (major === 4 && directory.readUInt32LE(at + 0x7c) !== 0) fail();
    entries.push({ name, type, child: directory.readUInt32LE(at + 0x4c), start: directory.readUInt32LE(at + 0x74),
      size: directory.readUInt32LE(at + 0x78) });
  }
  const root = entries[0];
  if (!root || root.type !== 5) return false;
  const used = entries.slice(1).filter(e => e.type !== 0);
  if (used.length > MAX_ENTRIES) return false;
  for (const entry of used) {
    if (/vba/i.test(entry.name) || (entry.type === 1 && entry.name.toLowerCase() !== 'objectpool')) return false;
    if (entry.type === 1 && entry.child !== NONE) return false;
  }

  const miniStream = read(root.start, fat, sectorSize, sector, root.size);
  const miniFat: number[] = [];
  if (miniFatSectors) {
    const table = read(firstMiniFat, fat, sectorSize, sector, miniFatSectors * sectorSize);
    for (let i = 0; i < table.length; i += 4) miniFat.push(table.readUInt32LE(i));
  }
  const stream = (name: string) => {
    const entry = used.find(e => e.type === 2 && e.name === name);
    if (!entry) return null;
    if (entry.size < cutoff) {
      return read(entry.start, miniFat, 64, id => {
        const at = id * 64;
        if (at + 64 > miniStream.length) fail();
        return miniStream.subarray(at, at + 64);
      }, entry.size);
    }
    return read(entry.start, fat, sectorSize, sector, entry.size);
  };
  const word = stream('WordDocument');
  if (!word || word.length < 12 || word[0] !== 0xec || word[1] !== 0xa5 || (word[11]! & 1) !== 0) return false;
  const table = stream((word[11]! & 2) !== 0 ? '1Table' : '0Table');
  return !!table && table.length > 0;
}
