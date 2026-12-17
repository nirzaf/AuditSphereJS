/** A version 3 compound file: FAT at sector 0, directory at 1, then each stream in whole sectors. */
export function compoundFile(streams: { name: string; data?: Buffer; type?: number; child?: number }[]) {
  const sector = 512, END = 0xfffffffe, FREE = 0xffffffff, NONE = 0xffffffff;
  const fat = Buffer.alloc(sector, 0xff);
  fat.writeUInt32LE(0xfffffffd, 0);
  fat.writeUInt32LE(END, 4);
  const sectors: Buffer[] = [];
  const directory = Buffer.alloc(sector * 2);
  let next = 2;
  const entry = (index: number, name: string, type: number, start: number, size: number, child = NONE) => {
    const at = index * 128;
    const encoded = Buffer.from(name + '\0', 'utf16le');
    encoded.copy(directory, at);
    directory.writeUInt16LE(encoded.length, at + 0x40);
    directory[at + 0x42] = type;
    directory[at + 0x43] = 1;
    directory.writeUInt32LE(NONE, at + 0x44);
    directory.writeUInt32LE(index + 1 < streams.length + 1 ? index + 1 : NONE, at + 0x48);
    directory.writeUInt32LE(child, at + 0x4c);
    directory.writeUInt32LE(start, at + 0x74);
    directory.writeUInt32LE(size, at + 0x78);
  };
  // Two directory sectors keep the chain realistic.
  fat.writeUInt32LE(2, 4);
  fat.writeUInt32LE(END, 8);
  next = 3;
  entry(0, 'Root Entry', 5, END, 0, 1);
  streams.forEach((stream, index) => {
    const data = stream.data ?? Buffer.alloc(0);
    const count = Math.ceil(data.length / sector);
    const start = count ? next : END;
    for (let i = 0; i < count; i++) {
      fat.writeUInt32LE(i + 1 < count ? next + 1 : END, next * 4);
      const chunk = Buffer.alloc(sector);
      data.copy(chunk, 0, i * sector, (i + 1) * sector);
      sectors.push(chunk);
      next++;
    }
    entry(index + 1, stream.name, stream.type ?? 2, start, data.length, stream.child);
  });
  const header = Buffer.alloc(sector, 0);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header);
  header.writeUInt16LE(0x3e, 0x18);
  header.writeUInt16LE(3, 0x1a);
  header.writeUInt16LE(0xfffe, 0x1c);
  header.writeUInt16LE(9, 0x1e);
  header.writeUInt16LE(6, 0x20);
  header.writeUInt32LE(1, 0x2c);
  header.writeUInt32LE(1, 0x30);
  header.writeUInt32LE(4096, 0x38);
  header.writeUInt32LE(END, 0x3c);
  header.writeUInt32LE(END, 0x44);
  for (let i = 0; i < 109; i++) header.writeUInt32LE(i === 0 ? 0 : FREE, 0x4c + i * 4);
  return Buffer.concat([header, fat, directory, ...sectors]);
}

/** A WordDocument stream with the FIB magic and the given flag byte. */
export function wordStream(flags = 0) {
  const data = Buffer.alloc(4096);
  data[0] = 0xec; data[1] = 0xa5; data[11] = flags;
  return data;
}

/** A minimal legacy Word file that passes admission. */
export function legacyWord() {
  return compoundFile([{ name: 'WordDocument', data: wordStream() }, { name: '0Table', data: Buffer.alloc(4096, 1) }]);
}
