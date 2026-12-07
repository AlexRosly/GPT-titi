const crypto = require('node:crypto');
const { readDirectory, readMember } = require('./officeInputZip');
const { fail } = require('./validation');

// 1980-01-01 00:00:00 is representable in DOS time without a time zone.
const FIXED_DOS_TIME = 0x00210000;
const directoryLimits = { plainHeaders: true, maxEntries: 3000, maxExpanded: 128 * 1024 ** 2, maxPart: 64 * 1024 ** 2 };
const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';

function xlsxDirectory(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > 25 * 1024 ** 2) return null;
  try {
    const entries = readDirectory(buffer, directoryLimits);
    if (!entries.has('xl/workbook.xml')) return null;
    for (const name of entries.keys()) {
      if (/_xmlsignatures|\.sigs$|vbaproject/i.test(name)) return null;
    }
    // Unrecognised, signed and macro-enabled packages keep raw-byte identity.
    for (const path of ['[Content_Types].xml', '_rels/.rels']) {
      const part = entries.get(path);
      if (!part || part.length > 512 * 1024) return null;
      const xml = new TextDecoder('utf-8', { fatal: true }).decode(readMember(buffer, part));
      if (/[&\x00]|<!|digital-signature|macroenabled|vbaproject/i.test(xml)) return null;
      if (path === '[Content_Types].xml' && !xml.includes(XLSX_CONTENT_TYPE)) return null;
    }
    return entries;
  } catch {
    return null;
  }
}

// Only the caller can tell that a file came from GPTiti's XLSX generator.
// Byte identity includes compressed member data, paths, ordering, XML and all
// archive metadata except the two fixed-width DOS timestamps per entry.
function inspectGeneratedXlsx(buffer) {
  const entries = xlsxDirectory(buffer);
  if (!entries) return null;
  const canonical = Buffer.from(buffer);
  const times = Buffer.alloc(entries.size * 8);
  let position = 0;
  for (const { local, central } of entries.values()) {
    buffer.copy(times, position, local + 10, local + 14);
    buffer.copy(times, position + 4, central + 12, central + 16);
    canonical.writeUInt32LE(FIXED_DOS_TIME, local + 10);
    canonical.writeUInt32LE(FIXED_DOS_TIME, central + 12);
    position += 8;
  }
  const key = 'xlsx-dos-v1:' + crypto.createHash('sha256').update(canonical).digest('hex');
  return { key, canonical, times };
}

function restoreXlsxTimes(buffer, times) {
  const entries = xlsxDirectory(buffer);
  if (!entries || !Buffer.isBuffer(times) || times.length !== entries.size * 8) throw fail('FILE_UNAVAILABLE', 503);
  const original = Buffer.from(buffer);
  let position = 0;
  for (const { local, central } of entries.values()) {
    times.copy(original, local + 10, position, position + 4);
    times.copy(original, central + 12, position + 4, position + 8);
    position += 8;
  }
  return original;
}

module.exports = { inspectGeneratedXlsx, restoreXlsxTimes };
