import { BadRequestException } from '@nestjs/common';
import { ALLOWED_DOCUMENT_MIME_TYPES, MAX_DOCUMENT_BYTES } from './dto/document.dto';

export interface ValidatedFileSignature {
  detectedMimeType: string;
  sizeBytes: number;
}

const PE_MAGIC = Buffer.from([0x4d, 0x5a]); // MZ (Windows PE/EXE/DLL)
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]); // \x7fELF
const MACH_O_MAGICS = [
  Buffer.from([0xfe, 0xed, 0xfa, 0xce]),
  Buffer.from([0xfe, 0xed, 0xfa, 0xcf]),
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
  Buffer.from([0xce, 0xfa, 0xed, 0xfe]),
];
const SHEBANG_MAGIC = Buffer.from([0x23, 0x21]); // #!
const PDF_MAGIC = Buffer.from('%PDF-');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const RIFF_MAGIC = Buffer.from('RIFF');
const WEBP_MAGIC = Buffer.from('WEBP');

function isExecutableHeader(buf: Buffer): boolean {
  if (buf.length >= 2 && buf.subarray(0, 2).equals(PE_MAGIC)) return true;
  if (buf.length >= 4 && buf.subarray(0, 4).equals(ELF_MAGIC)) return true;
  if (buf.length >= 2 && buf.subarray(0, 2).equals(SHEBANG_MAGIC)) return true;
  if (buf.length >= 4 && MACH_O_MAGICS.some((m) => buf.subarray(0, 4).equals(m))) return true;
  return false;
}

function isSafeCsvContent(buf: Buffer): boolean {
  if (buf.length === 0) return false;
  // Inspect full CSV payload to reject binary NUL bytes or control characters anywhere in the file (AUDIT-NEW-41).
  for (let i = 0; i < buf.length; i++) {
    const byte = buf[i]!;
    if (byte === 0x00 || byte < 0x09 || (byte > 0x0d && byte < 0x20)) {
      return false;
    }
  }
  return true;
}

/**
 * Validates actual file magic bytes against declared MIME type.
 * Never trusts filename extensions or client MIME headers alone.
 */
export function validateDocumentSignature(
  buffer: Buffer,
  declaredMimeType: string,
): ValidatedFileSignature {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new BadRequestException('Uploaded document payload is empty.');
  }
  if (buffer.length > MAX_DOCUMENT_BYTES) {
    throw new BadRequestException(`Document exceeds maximum size of ${MAX_DOCUMENT_BYTES} bytes.`);
  }
  if (
    !ALLOWED_DOCUMENT_MIME_TYPES.includes(
      declaredMimeType as (typeof ALLOWED_DOCUMENT_MIME_TYPES)[number],
    )
  ) {
    throw new BadRequestException(
      `Unsupported document MIME type. Allowed: ${ALLOWED_DOCUMENT_MIME_TYPES.join(', ')}`,
    );
  }
  if (isExecutableHeader(buffer)) {
    throw new BadRequestException('Executable binary payloads are strictly rejected.');
  }

  let matches = false;
  switch (declaredMimeType) {
    case 'application/pdf':
      matches = buffer.length >= 5 && buffer.subarray(0, 5).equals(PDF_MAGIC);
      break;
    case 'image/png':
      matches = buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_MAGIC);
      break;
    case 'image/jpeg':
      matches = buffer.length >= 3 && buffer.subarray(0, 3).equals(JPEG_MAGIC);
      break;
    case 'image/webp':
      matches =
        buffer.length >= 12 &&
        buffer.subarray(0, 4).equals(RIFF_MAGIC) &&
        buffer.subarray(8, 12).equals(WEBP_MAGIC);
      break;
    case 'text/csv':
      matches = isSafeCsvContent(buffer);
      break;
    default:
      matches = false;
  }

  if (!matches) {
    throw new BadRequestException(
      `File binary signature does not match declared MIME type (${declaredMimeType}).`,
    );
  }

  return {
    detectedMimeType: declaredMimeType,
    sizeBytes: buffer.length,
  };
}
