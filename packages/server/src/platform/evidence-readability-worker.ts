import { parentPort, workerData } from 'node:worker_threads';
import { crc32 } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { inspectOfficeArchive } from './workbook-archive.js';
import { isSafeWordBinary } from './word-binary.js';

// This module runs under the pinned Bun worker. Keep its API local to avoid merging
// Bun's browser stream globals into the server's Node stream declarations.
declare const Bun: {
  Image: new (bytes: Uint8Array, options: { maxPixels: number }) => {
    metadata(): Promise<{ format: string; width: number; height: number }>;
    resize(width: number, height: number): { png(): { toBuffer(): Promise<Uint8Array> } };
  };
};

const word = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main']);
const office = new Set(['http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument']);
const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
const rels = 'http://schemas.openxmlformats.org/package/2006/relationships';
const mainType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const reject = (): never => { throw new Error('Invalid evidence'); };

const unsafeWordField = (instruction: string) => /^(?:DDE|INCLUDETEXT|INCLUDEPICTURE|LINK|EMBED)/i.test(instruction.trimStart());
const unsafeWordPart = (name: string) =>
  /(?:^|\/)embeddings(?:\/|$)/i.test(name) || !/\.(?:xml|rels|png|jpe?g)$/i.test(name);
const unsafeRelationship = (type: string, mode: string) =>
  mode.trim().toLowerCase() === 'external' || /\/(?:oleobject|package)$/i.test(type.trim());

function wordDocument(bytes: Buffer, admission: boolean) {
  if (bytes.readUInt32LE(0) !== 0x04034b50) return false;
  let declarations = 0, links = 0, bodies = 0;
  const names = new Set<string>();
  inspectOfficeArchive(bytes, 'docx', (name, part) => {
    const key = decodeURIComponent(name).toLowerCase();
    if (names.has(key) || key.includes('\\') || key.split('/').includes('..') ||
        /vbaproject|vbadata|\.docm$|\.dotm$|activex\//i.test(key)) reject();
    if (admission && unsafeWordPart(key)) reject();
    names.add(key);
    if (!/\.(?:xml|rels)$/i.test(admission ? key : name)) return;
    const xml = new SaxesParser({ xmlns: true });
    const relationshipPart = admission && /\.rels$/i.test(key);
    let depth = 0, root = '';
    let instructionDepth = 0, instruction = '', fieldInstruction = '';
    // Limit the first token retained from each run and from a split instruction.
    const prefix = (current: string, next: string) => current ? current + next.slice(0, 32 - current.length) : next.trimStart().slice(0, 32);
    const addInstructionText = (text: string) => {
      if (instructionDepth) instruction = prefix(instruction, text);
    };
    xml.on('doctype', reject);
    xml.on('opentag', tag => {
      if (++depth > 128) reject();
      const attr = (key: string) => tag.attributes[key]?.value ?? '';
      if (/macroenabled|vba(?:project|data)|activex/i.test(attr('ContentType') + ' ' + attr('Type'))) reject();
      if (depth === 1) {
        root = tag.uri;
        if (relationshipPart && (root !== rels || tag.local !== 'Relationships')) reject();
        if (name === '[Content_Types].xml' && (root !== types || tag.local !== 'Types')) reject();
        if (name === '_rels/.rels' && (root !== rels || tag.local !== 'Relationships')) reject();
        if (name === 'word/document.xml' && (!word.has(root) || tag.local !== 'document')) reject();
      }
      if (relationshipPart && tag.uri === rels && tag.local === 'Relationship' &&
          unsafeRelationship(attr('Type'), attr('TargetMode'))) reject();
      if (admission && word.has(tag.uri)) {
        if (tag.local === 'fldChar') fieldInstruction = '';
        if (tag.local === 'instrText') {
          if (instructionDepth) reject();
          instructionDepth = depth;
          instruction = '';
        }
        if (tag.local === 'fldSimple') {
          const field = Object.values(tag.attributes).find(item => item.local === 'instr' && word.has(item.uri));
          if (field && unsafeWordField(field.value)) reject();
        }
      }
      if (depth !== 2 || tag.uri !== root) return;
      if (name === '[Content_Types].xml' && tag.local === 'Override' && attr('PartName') === '/word/document.xml') {
        if (attr('ContentType') !== mainType) reject();
        declarations++;
      }
      if (name === '_rels/.rels' && tag.local === 'Relationship' && office.has(attr('Type'))) {
        if (!/^\/?word\/document\.xml$/.test(attr('Target')) || !attr('Id') ||
            !['', 'Internal'].includes(attr('TargetMode'))) reject();
        links++;
      }
      if (name === 'word/document.xml' && tag.local === 'body') bodies++;
    });
    xml.on('text', addInstructionText);
    xml.on('cdata', addInstructionText);
    xml.on('closetag', () => {
      if (depth === instructionDepth) {
        fieldInstruction = prefix(fieldInstruction, instruction);
        if (unsafeWordField(instruction) || unsafeWordField(fieldInstruction)) reject();
        instructionDepth = 0;
      }
      depth--;
    });
    xml.write(new TextDecoder('utf-8', { fatal: true }).decode(part)).close();
  });
  return declarations === 1 && links === 1 && bodies === 1;
}

// Decoders can recover partial files. Require the complete container as well as a real pixel decode.
function completePng(bytes: Buffer) {
  if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return false;
  let data = false;
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const end = at + 8 + length;
    if (end + 4 > bytes.length || crc32(bytes.subarray(at + 4, end)) !== bytes.readUInt32BE(end)) return false;
    const type = bytes.toString('latin1', at + 4, at + 8);
    if (at === 8 && (type !== 'IHDR' || length !== 13)) return false;
    if (type === 'IDAT' && length) data = true;
    if (type === 'IEND') return data && length === 0 && end + 4 === bytes.length;
    at = end + 4;
  }
  return false;
}

async function readable(bytes: Buffer, format: string) {
  if (format === 'docx' || format === 'docx-admission') return wordDocument(bytes, format === 'docx-admission');
  if (format === 'doc' || format === 'doc-admission') return isSafeWordBinary(bytes);
  const admission = format === 'jpeg-admission' || format === 'png-admission';
  const imageType = format === 'png-admission' ? 'png' : format === 'jpeg-admission' ? 'jpeg' : format;
  if (imageType === 'png' ? !completePng(bytes) :
      imageType !== 'jpeg' || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  // The stricter cap applies to new admissions and previews. Retained downloads
  // still use their historical bound and are never converted or re-encoded.
  const maxPixels = admission ? 16_000_000 : 40_000_000;
  const image = new Bun.Image(bytes, { maxPixels });
  const { width, height, format: detected } = await image.metadata();
  if (detected !== imageType || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= 0 || height <= 0 || width * height > maxPixels) return false;
  // Force decompression. The thumbnail is discarded and only the original evidence is retained.
  return (await image.resize(1, 1).png().toBuffer()).length > 0;
}

readable(Buffer.from(workerData.bytes as ArrayBuffer), workerData.format).then(
  value => parentPort?.postMessage({ readable: value }),
  () => parentPort?.postMessage({ readable: false }),
);
