import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

/**
 * A minimal WordprocessingML (.docx) writer for the source's data-driven commercial documents (source
 * CommercialDocumentRenderer, built on the Open XML SDK). A document is one package with three parts: the
 * content types, the package relationship and word/document.xml, which is what WordprocessingDocument.Create
 * with one main part produces. Elements are written in schema order, and table grids and full page margins are
 * included so the package validates; the source omits both and Word tolerates that.
 *
 * The package is deterministic: the same model always gives the same bytes (fixed entry times), so a stored
 * document's SHA-256 identifies its content.
 */

export const DOCX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** A run; `font: null` leaves the document's default font, as the source's deliverable renderer does. */
export type DocxRun = { text: string; bold?: boolean; size?: number; color?: string | null; font?: string | null };
export type DocxParagraph = {
  kind: 'paragraph'; runs: DocxRun[]; spaceBefore?: number; spaceAfter?: number; align?: 'left' | 'right';
  bottomBorder?: { color: string; size: number; space: number };
};
export type DocxTableBorder = { color: string; size: number };
export type DocxTable = {
  kind: 'table'; header: string[]; rows: string[][]; rightAligned: number[]; headerFill: string;
  borders: { top: DocxTableBorder; bottom: DocxTableBorder; insideHorizontal: DocxTableBorder };
  cellSize: number;
};
/**
 * An inline PNG picture in its own paragraph (source AuditDeliverableRenderer.Picture): scaled to at most 6 cm wide
 * at 96 dpi, aspect kept. `imageId` is the drawing's document-wide identity and names its media part.
 */
export type DocxImage = { kind: 'image'; png: Uint8Array; widthPixels: number; heightPixels: number; imageId: number; name: string };
export type DocxBlock = DocxParagraph | DocxTable | DocxImage;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** XML 1.0 forbids most control characters; one in stored text becomes U+FFFD instead of a corrupt document. */
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export const xmlText = (value: string) => value.replace(INVALID_XML, '�')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const hex = (value: string) => {
  if (!/^[0-9A-F]{6}$/.test(value)) throw new Error('A document colour must be six upper-case hex digits.');
  return value;
};

function run(r: DocxRun) {
  const font = r.font === undefined ? 'Calibri' : r.font;
  const props = [
    font ? `<w:rFonts w:ascii="${xmlText(font)}" w:hAnsi="${xmlText(font)}"/>` : '',
    r.bold ? '<w:b/>' : '',
    r.color ? `<w:color w:val="${hex(r.color)}"/>` : '',
    `<w:sz w:val="${r.size ?? 20}"/>`,
  ].join('');
  return `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${xmlText(r.text)}</w:t></w:r>`;
}

function paragraph(p: DocxParagraph) {
  const border = p.bottomBorder
    ? `<w:pBdr><w:bottom w:val="single" w:sz="${p.bottomBorder.size}" w:space="${p.bottomBorder.space}" w:color="${hex(p.bottomBorder.color)}"/></w:pBdr>`
    : '';
  const spacing = `<w:spacing w:before="${p.spaceBefore ?? 0}" w:after="${p.spaceAfter ?? 0}"/>`;
  const jc = p.align ? `<w:jc w:val="${p.align}"/>` : '';
  return `<w:p><w:pPr>${border}${spacing}${jc}</w:pPr>${p.runs.map(run).join('')}</w:p>`;
}

function table(t: DocxTable) {
  const columns = t.header.length;
  if (columns === 0 || t.rows.some(row => row.length !== columns)) throw new Error('Every table row needs one cell per column.');
  const border = (name: string, b: DocxTableBorder) => `<w:${name} w:val="single" w:sz="${b.size}" w:space="0" w:color="${hex(b.color)}"/>`;
  const width = Math.floor(9638 / columns);
  const row = (cells: string[], header: boolean) => `<w:tr>${cells.map((text, i) => {
    const shading = header ? `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${hex(t.headerFill)}"/></w:tcPr>` : '';
    return `<w:tc>${shading}${paragraph({
      kind: 'paragraph', spaceBefore: 40, spaceAfter: 40, align: t.rightAligned.includes(i) ? 'right' : 'left',
      runs: [{ text, bold: header, size: t.cellSize, color: header ? 'FFFFFF' : null }],
    })}</w:tc>`;
  }).join('')}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${border('top', t.borders.top)}${border('bottom', t.borders.bottom)}` +
    `${border('insideH', t.borders.insideHorizontal)}</w:tblBorders></w:tblPr>` +
    `<w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>` +
    `${row(t.header, true)}${t.rows.map(r => row(r, false)).join('')}</w:tbl>`;
}

const DRAWING_NS = ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' +
  ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
  ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
  ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const imageRelationship = (image: DocxImage) => `rIdImage${image.imageId}`;

function picture(image: DocxImage) {
  // 1 px at 96 dpi = 9525 EMU; at most 6 cm (2,160,000 EMU) wide.
  const maxWidth = 6n * 360000n;
  let cx = BigInt(image.widthPixels) * 9525n, cy = BigInt(image.heightPixels) * 9525n;
  if (cx > maxWidth) { cy = cy * maxWidth / cx; cx = maxWidth; }
  return `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${image.imageId}" name="${xmlText(image.name)}"/>` +
    '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
    '<pic:nvPicPr><pic:cNvPr id="0" name="signature.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
    `<pic:blipFill><a:blip r:embed="${imageRelationship(image)}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}

function images(blocks: DocxBlock[]): DocxImage[] {
  const found = blocks.filter((b): b is DocxImage => b.kind === 'image');
  const ids = new Set<number>();
  for (const image of found) {
    if (!Number.isInteger(image.imageId) || image.imageId < 1 || ids.has(image.imageId) || !Number.isInteger(image.widthPixels)
        || !Number.isInteger(image.heightPixels) || image.widthPixels < 1 || image.heightPixels < 1 || image.png.length === 0)
      throw new Error('A document picture is malformed.');
    ids.add(image.imageId);
  }
  return found;
}

/** word/document.xml for an A4 page with 2 cm margins, as the source sets them. */
export function documentXml(blocks: DocxBlock[]) {
  const body = blocks.map(b => (b.kind === 'table' ? table(b) : b.kind === 'image' ? picture(b) : paragraph(b))).join('');
  // Drawing namespaces are declared only when a picture is present, so text-only documents keep their exact bytes.
  const ns = images(blocks).length ? DRAWING_NS : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"${ns}><w:body>${body}` +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>' +
    '</w:body></w:document>';
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';
const PACKAGE_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="R1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

/** A deflated ZIP archive with fixed entry times (1980-01-01 00:00), so equal content gives equal bytes. */
export function zip(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const compressed = deflateRawSync(entry.data);
    const crc = crc32(entry.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(entry.data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10); central.writeUInt16LE(0, 12); central.writeUInt16LE(0x21, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(entry.data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); central.writeUInt16LE(0, 32); central.writeUInt16LE(0, 34); central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38); central.writeUInt32LE(offset, 42);
    locals.push(local, name, compressed);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

/** A custom document property, as the Open XML SDK writes one (docProps/custom.xml, a text value). */
export type DocxCustomProperty = { formatId: string; propertyId: number; name: string; value: string };
const CUSTOM_PROPERTIES_TYPE = 'application/vnd.openxmlformats-officedocument.custom-properties+xml';
const CUSTOM_PROPERTIES_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties';

export function renderDocx(blocks: DocxBlock[], custom: DocxCustomProperty[] = []): Uint8Array {
  const utf8 = (text: string) => new Uint8Array(Buffer.from(text, 'utf8'));
  const pictures = images(blocks);
  if (pictures.length > 0) {
    if (custom.length > 0) throw new Error('Pictures and custom document properties are not combined.');
    const types = CONTENT_TYPES.replace('<Default Extension="xml"', '<Default Extension="png" ContentType="image/png"/><Default Extension="xml"');
    const documentRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      pictures.map(image => `<Relationship Id="${imageRelationship(image)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${image.imageId}.png"/>`).join('') +
      '</Relationships>';
    return zip([
      { name: '[Content_Types].xml', data: utf8(types) },
      { name: '_rels/.rels', data: utf8(PACKAGE_RELS) },
      { name: 'word/document.xml', data: utf8(documentXml(blocks)) },
      { name: 'word/_rels/document.xml.rels', data: utf8(documentRels) },
      ...pictures.map(image => ({ name: `word/media/image${image.imageId}.png`, data: new Uint8Array(image.png) })),
    ]);
  }
  if (custom.length === 0) return packageWordDocument(documentXml(blocks));
  for (const property of custom)
    if (!/^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/.test(property.formatId) || !Number.isInteger(property.propertyId)
        || property.propertyId < 2 || property.name.length === 0) throw new Error('A custom document property is malformed.');
  const types = CONTENT_TYPES.replace('</Types>', `<Override PartName="/docProps/custom.xml" ContentType="${CUSTOM_PROPERTIES_TYPE}"/></Types>`);
  const rels = PACKAGE_RELS.replace('</Relationships>', `<Relationship Id="R2" Type="${CUSTOM_PROPERTIES_REL}" Target="docProps/custom.xml"/></Relationships>`);
  const properties = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    custom.map(c => `<property fmtid="${c.formatId}" pid="${c.propertyId}" name="${xmlText(c.name)}"><vt:lpwstr>${xmlText(c.value)}</vt:lpwstr></property>`).join('') +
    '</Properties>';
  return zip([
    { name: '[Content_Types].xml', data: utf8(types) },
    { name: '_rels/.rels', data: utf8(rels) },
    { name: 'word/document.xml', data: utf8(documentXml(blocks)) },
    { name: 'docProps/custom.xml', data: utf8(properties) },
  ]);
}

const MAX_ENTRIES = 64, MAX_PART = 16 * 1024 * 1024;

/** The entries of a ZIP archive, read through its central directory; null when the archive is malformed. */
export function unzip(bytes: Uint8Array): Map<string, Buffer> | null {
  try {
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = data.length - 22;
    if (end < 0 || data.readUInt32LE(end) !== 0x06054b50 || data.readUInt16LE(end + 20) !== 0) return null;
    const count = data.readUInt16LE(end + 10);
    if (count > MAX_ENTRIES) return null;
    let at = data.readUInt32LE(end + 16);
    const files = new Map<string, Buffer>();
    for (let i = 0; i < count; i++) {
      if (at + 46 > end || data.readUInt32LE(at) !== 0x02014b50) return null;
      const method = data.readUInt16LE(at + 10), crc = data.readUInt32LE(at + 16), size = data.readUInt32LE(at + 20), length = data.readUInt32LE(at + 24);
      const nameLength = data.readUInt16LE(at + 28), local = data.readUInt32LE(at + 42);
      if (length > MAX_PART || (method !== 0 && method !== 8) || local + 30 > end || data.readUInt32LE(local) !== 0x04034b50) return null;
      const name = data.subarray(at + 46, at + 46 + nameLength).toString('utf8');
      const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
      if (start + size > end || files.has(name)) return null;
      const raw = data.subarray(start, start + size);
      const body = method === 8 ? inflateRawSync(raw, { maxOutputLength: MAX_PART }) : Buffer.from(raw);
      if (body.length !== length || (crc32(body) >>> 0) !== crc) return null;
      files.set(name, body);
      at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
    }
    return files;
  } catch {
    return null;
  }
}

const unescapeXml = (text: string) => text.includes('&') && /&(?!(?:amp|lt|gt|quot|apos);)/.test(text) ? null
  : text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&');

/**
 * The custom document properties of a package written by renderDocx, found through the package relationship.
 * Returns null for anything renderDocx would not have written: a property that is not a single text value, a
 * missing or extra relationship, or a malformed archive.
 */
export function readDocxCustomProperties(bytes: Uint8Array): DocxCustomProperty[] | null {
  const files = unzip(bytes);
  const rels = files?.get('_rels/.rels')?.toString('utf8');
  if (!files || !rels) return null;
  const targets = [...rels.matchAll(/<Relationship\s+Id="[^"]*"\s+Type="([^"]*)"\s+Target="([^"]*)"\s*\/>/g)].filter(m => m[1] === CUSTOM_PROPERTIES_REL);
  if (targets.length === 0) return [];
  if (targets.length !== 1) return null;
  const xml = files.get(targets[0][2].replace(/^\//, ''))?.toString('utf8');
  if (!xml) return null;
  const body = /^<\?xml [^?]*\?><Properties xmlns="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/custom-properties" xmlns:vt="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/docPropsVTypes">(.*)<\/Properties>$/s.exec(xml)?.[1];
  if (body === undefined) return null;
  const property = /<property fmtid="([^"]*)" pid="(\d{1,9})" name="([^"]*)"><vt:lpwstr>([^<]*)<\/vt:lpwstr><\/property>/y;
  const result: DocxCustomProperty[] = [];
  let at = 0;
  while (at < body.length) {
    property.lastIndex = at;
    const match = property.exec(body);
    if (!match) return null;
    const name = unescapeXml(match[3]), value = unescapeXml(match[4]);
    if (name === null || value === null) return null;
    result.push({ formatId: match[1], propertyId: Number(match[2]), name, value });
    at = property.lastIndex;
  }
  return result;
}

// For trusted, fully serialized WordprocessingML without images or additional relationships.
export function packageWordDocument(xml: string): Uint8Array {
  return zip([
    { name: '[Content_Types].xml', data: Buffer.from(CONTENT_TYPES) },
    { name: '_rels/.rels', data: Buffer.from(PACKAGE_RELS) },
    { name: 'word/document.xml', data: Buffer.from(xml) },
  ]);
}
