import { BadRequestException } from '@nestjs/common';
import { inflateRawSync } from 'node:zlib';

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB binary / CSV limit
export const MAX_IMPORT_ROWS = 2000;
const MAX_XLSX_ENTRIES = 64;
const MAX_XLSX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;

export interface ParsedTabularSheet {
  headers: string[];
  rows: Array<Record<string, string>>;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    );
}

function assertSafeXmlPayload(xml: string, entryName: string): void {
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new BadRequestException(
      `Unsafe XML declaration rejected inside workbook entry "${entryName}".`,
    );
  }
}

export function normalizeHeaderKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * Neutralizes spreadsheet formula triggers (`=`, `+`, `-`, `@`, tab, CR) when exporting error CSVs.
 */
export function sanitizeSpreadsheetCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Converts Excel 1900-date-system serial numbers (e.g. 46000) into YYYY-MM-DD strings cleanly.
 */
export function parseFlexibleDateValue(raw: string): Date | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d{4,6}(\.\d+)?$/.test(trimmed)) {
    const serial = Number(trimmed);
    if (Number.isFinite(serial) && serial >= 1 && serial <= 100_000) {
      // Excel epoch offset accounting for Excel's 1900 leap-year bug
      const utcMs = Math.round((serial - 25569) * 86400 * 1000);
      const dt = new Date(utcMs);
      return Number.isNaN(dt.getTime()) ? null : dt;
    }
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function parseCsvBuffer(buffer: Buffer): ParsedTabularSheet {
  if (buffer.length === 0) {
    throw new BadRequestException('CSV file is empty.');
  }
  if (buffer.length > MAX_IMPORT_BYTES) {
    throw new BadRequestException(`Import file exceeds maximum size of ${MAX_IMPORT_BYTES} bytes.`);
  }

  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i]!;
    if (byte === 0x00 || byte < 0x09 || (byte > 0x0d && byte < 0x20)) {
      throw new BadRequestException(
        'CSV file contains invalid binary or control characters and was rejected.',
      );
    }
  }

  let text = buffer.toString('utf8');
  if (text.startsWith('\uFEFF')) {
    text = text.slice(1);
  }

  const matrix: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true;
      } else {
        throw new BadRequestException('Malformed CSV quote sequence.');
      }
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.trim());
      matrix.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      matrix.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new BadRequestException('Malformed CSV: unclosed quoted field.');
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    matrix.push(row);
  }

  return buildSheetFromMatrix(matrix);
}

interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function findZipEndOfCentralDir(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 65_557);
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (
      buffer[i] === 0x50 &&
      buffer[i + 1] === 0x4b &&
      buffer[i + 2] === 0x05 &&
      buffer[i + 3] === 0x06
    ) {
      return i;
    }
  }
  return -1;
}

function readXlsxZipEntries(buffer: Buffer): Map<string, Buffer> {
  if (
    buffer.length < 22 ||
    buffer[0] !== 0x50 ||
    buffer[1] !== 0x4b ||
    buffer[2] !== 0x03 ||
    buffer[3] !== 0x04
  ) {
    throw new BadRequestException('Uploaded .xlsx file does not have a valid ZIP/OOXML signature.');
  }

  const eocdOffset = findZipEndOfCentralDir(buffer);
  if (eocdOffset < 0) {
    throw new BadRequestException('Malformed .xlsx archive (missing End of Central Directory).');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_XLSX_ENTRIES) {
    throw new BadRequestException('Workbook contains too many archive entries and was rejected.');
  }
  if (centralDirOffset + centralDirSize > buffer.length) {
    throw new BadRequestException('Malformed .xlsx central directory bounds.');
  }

  const entries: ZipEntry[] = [];
  let cursor = centralDirOffset;
  let declaredUncompressedTotal = 0;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new BadRequestException('Malformed .xlsx central directory entry.');
    }
    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (name.includes('..') || name.startsWith('/') || name.includes('\\')) {
      throw new BadRequestException('Unsafe archive entry path rejected in .xlsx file.');
    }
    if (/vbaproject\.bin$/i.test(name) || /encryptedpackage/i.test(name)) {
      throw new BadRequestException(
        'Macro-enabled or encrypted Excel workbooks are not permitted.',
      );
    }

    declaredUncompressedTotal += uncompressedSize;
    if (declaredUncompressedTotal > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new BadRequestException('Excel workbook uncompressed size exceeds safety limits.');
    }

    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  const result = new Map<string, Buffer>();
  let actualUncompressedTotal = 0;

  for (const entry of entries) {
    if (entry.localHeaderOffset + 30 > buffer.length) {
      throw new BadRequestException('Malformed .xlsx local file header.');
    }
    if (buffer.readUInt32LE(entry.localHeaderOffset) !== 0x04034b50) {
      throw new BadRequestException('Invalid .xlsx local file header signature.');
    }
    const lNameLen = buffer.readUInt16LE(entry.localHeaderOffset + 26);
    const lExtraLen = buffer.readUInt16LE(entry.localHeaderOffset + 28);
    const dataStart = entry.localHeaderOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buffer.length) {
      throw new BadRequestException('Truncated .xlsx entry payload.');
    }
    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    let inflated: Buffer;
    if (entry.compressionMethod === 0) {
      inflated = Buffer.from(compressedSlice);
    } else if (entry.compressionMethod === 8) {
      inflated = inflateRawSync(compressedSlice, {
        maxOutputLength: MAX_XLSX_UNCOMPRESSED_BYTES,
      });
    } else {
      throw new BadRequestException(
        `Unsupported compression method (${entry.compressionMethod}) in .xlsx archive.`,
      );
    }

    actualUncompressedTotal += inflated.length;
    if (actualUncompressedTotal > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new BadRequestException('Decompressed .xlsx content exceeds safety limit.');
    }

    result.set(entry.name, inflated);
  }

  return result;
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      idx = idx * 26 + (code - 64);
    }
  }
  return Math.max(0, idx - 1);
}

function parseSharedStringsXml(xml: string): string[] {
  assertSafeXmlPayload(xml, 'xl/sharedStrings.xml');
  const strings: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1] ?? '';
    const tParts: string[] = [];
    const tRegex = /<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      tParts.push(decodeXmlEntities(tMatch[1] ?? ''));
    }
    strings.push(tParts.join(''));
  }
  return strings;
}

function resolveFirstWorksheetPath(files: Map<string, Buffer>): string {
  const wbBuf = files.get('xl/workbook.xml');
  const relsBuf = files.get('xl/_rels/workbook.xml.rels');
  if (wbBuf && relsBuf) {
    const wbXml = wbBuf.toString('utf8');
    const relsXml = relsBuf.toString('utf8');
    assertSafeXmlPayload(wbXml, 'xl/workbook.xml');
    assertSafeXmlPayload(relsXml, 'xl/_rels/workbook.xml.rels');

    const sheetMatch = /<sheet\b[^>]*\br:id="([^"]+)"/i.exec(wbXml);
    const relId = sheetMatch?.[1];
    if (relId) {
      const relRegex = /<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/gi;
      let m: RegExpExecArray | null;
      while ((m = relRegex.exec(relsXml)) !== null) {
        if (m[1] === relId && m[2]) {
          const target = m[2].replace(/^\/+/, '');
          const resolved = target.startsWith('xl/') ? target : `xl/${target}`;
          if (files.has(resolved)) {
            return resolved;
          }
        }
      }
    }
  }

  for (const name of files.keys()) {
    if (/^xl\/worksheets\/sheet1\.xml$/i.test(name)) return name;
  }
  for (const name of files.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) return name;
  }
  throw new BadRequestException('No worksheet XML found inside .xlsx workbook.');
}

function parseWorksheetXml(xml: string, sharedStrings: string[], entryName: string): string[][] {
  assertSafeXmlPayload(xml, entryName);
  const matrix: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowBody = rowMatch[1] ?? '';
    const rowValues: string[] = [];
    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    let fallbackColIdx = 0;

    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] ?? '';
      const cellBody = cellMatch[2] ?? '';
      const refMatch = /\br="([A-Z]+)\d+"/i.exec(attrs);
      const colIdx = refMatch?.[1]
        ? columnLettersToIndex(refMatch[1].toUpperCase())
        : fallbackColIdx;
      fallbackColIdx = colIdx + 1;

      while (rowValues.length <= colIdx) {
        rowValues.push('');
      }

      const typeMatch = /\bt="([^"]+)"/i.exec(attrs);
      const cellType = typeMatch?.[1] ?? 'n';

      if (cellType === 'inlineStr') {
        const tParts: string[] = [];
        const tRegex = /<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g;
        let tm: RegExpExecArray | null;
        while ((tm = tRegex.exec(cellBody)) !== null) {
          tParts.push(decodeXmlEntities(tm[1] ?? ''));
        }
        rowValues[colIdx] = tParts.join('').trim();
        continue;
      }

      const vMatch = /<v(?:\s+[^>]*)?>([\s\S]*?)<\/v>/i.exec(cellBody);
      const rawVal = decodeXmlEntities(vMatch?.[1] ?? '').trim();
      if (cellType === 's') {
        const ssIdx = Number.parseInt(rawVal, 10);
        rowValues[colIdx] =
          Number.isFinite(ssIdx) && ssIdx >= 0 && ssIdx < sharedStrings.length
            ? sharedStrings[ssIdx]!.trim()
            : '';
      } else if (cellType === 'b') {
        rowValues[colIdx] = rawVal === '1' || rawVal.toLowerCase() === 'true' ? 'true' : 'false';
      } else {
        rowValues[colIdx] = rawVal;
      }
    }

    if (rowValues.some((cell) => cell.length > 0)) {
      matrix.push(rowValues);
    }
  }

  return matrix;
}

export function parseXlsxBuffer(buffer: Buffer): ParsedTabularSheet {
  if (buffer.length === 0) {
    throw new BadRequestException('Excel workbook is empty.');
  }
  if (buffer.length > MAX_IMPORT_BYTES) {
    throw new BadRequestException(`Import file exceeds maximum size of ${MAX_IMPORT_BYTES} bytes.`);
  }

  const files = readXlsxZipEntries(buffer);
  const sharedStringsBuf = files.get('xl/sharedStrings.xml');
  const sharedStrings = sharedStringsBuf ? parseSharedStringsXml(sharedStringsBuf.toString('utf8')) : [];
  const sheetPath = resolveFirstWorksheetPath(files);
  const sheetBuf = files.get(sheetPath);
  if (!sheetBuf) {
    throw new BadRequestException('Unable to read primary worksheet inside .xlsx workbook.');
  }

  const matrix = parseWorksheetXml(sheetBuf.toString('utf8'), sharedStrings, sheetPath);
  return buildSheetFromMatrix(matrix);
}

function buildSheetFromMatrix(matrix: string[][]): ParsedTabularSheet {
  const nonEmptyRows = matrix.filter((r) => r.some((cell) => cell.trim().length > 0));
  if (nonEmptyRows.length < 2) {
    throw new BadRequestException(
      'Import file must include a header row and at least one data row.',
    );
  }

  const rawHeaders = nonEmptyRows[0]!.map((h) => h.trim());
  const headers = rawHeaders.filter((h) => h.length > 0);
  if (headers.length === 0) {
    throw new BadRequestException('Import file header row cannot be empty.');
  }

  const seenHeaders = new Set<string>();
  for (const h of headers) {
    const key = h.toLowerCase();
    if (seenHeaders.has(key)) {
      throw new BadRequestException(`Ambiguous duplicate column header "${h}" in import file.`);
    }
    seenHeaders.add(key);
  }

  const dataRows = nonEmptyRows.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new BadRequestException(
      `Import batch exceeds maximum allowed rows (${MAX_IMPORT_ROWS}) per upload.`,
    );
  }

  const rows: Array<Record<string, string>> = dataRows.map((cells) => {
    const record: Record<string, string> = {};
    for (let i = 0; i < rawHeaders.length; i += 1) {
      const header = rawHeaders[i];
      if (!header) continue;
      record[header] = (cells[i] ?? '').trim();
    }
    return record;
  });

  return { headers, rows };
}
