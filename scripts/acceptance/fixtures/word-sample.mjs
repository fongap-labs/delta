/**
 * Minimal real DOCX builder for the Word pilot gate.
 *
 * Produces a valid OOXML package that python-docx can open: content types,
 * package relationships, and one body paragraph per input line. Entries are
 * stored (no compression) so the bytes are deterministic.
 */
import { crc32 } from 'node:zlib'

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`

const PACKAGE_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

/** One body paragraph with the default style. */
function paragraph(text) {
  return `<w:p><w:r><w:t xml:space="preserve">${text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')}</w:t></w:r></w:p>`
}

/** Escape-free document part for the given paragraph lines. */
function documentXml(lines) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map(paragraph).join('')}<w:sectPr/></w:body></w:document>`
}

/** One stored ZIP entry with its local header, data, and central directory record. */
function zipEntry(name, data, offset) {
  const nameBytes = Buffer.from(name, 'utf8')
  const checksum = crc32(data) >>> 0
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0x0800, 6)
  local.writeUInt16LE(0, 8)
  local.writeUInt16LE(0, 10)
  local.writeUInt16LE(0, 12)
  local.writeUInt32LE(checksum, 14)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(nameBytes.length, 26)
  local.writeUInt16LE(0, 28)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(0x0800, 8)
  central.writeUInt16LE(0, 10)
  central.writeUInt16LE(0, 12)
  central.writeUInt16LE(0, 14)
  central.writeUInt32LE(checksum, 16)
  central.writeUInt32LE(data.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(nameBytes.length, 28)
  central.writeUInt16LE(0, 30)
  central.writeUInt16LE(0, 32)
  central.writeUInt16LE(0, 34)
  central.writeUInt16LE(0, 36)
  central.writeUInt32LE(0, 38)
  central.writeUInt32LE(offset, 42)
  return { local: Buffer.concat([local, nameBytes, data]), central: Buffer.concat([central, nameBytes]) }
}

/**
 * Build one DOCX package.
 * @param lines - body paragraph texts
 * @returns the DOCX bytes
 */
export function buildDocx(lines) {
  const entries = [
    ['[Content_Types].xml', Buffer.from(CONTENT_TYPES, 'utf8')],
    ['_rels/.rels', Buffer.from(PACKAGE_RELS, 'utf8')],
    ['word/document.xml', Buffer.from(documentXml(lines), 'utf8')],
  ]
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, data] of entries) {
    const entry = zipEntry(name, data, offset)
    locals.push(entry.local)
    centrals.push(entry.central)
    offset += entry.local.length
  }
  const central = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, central, end])
}
