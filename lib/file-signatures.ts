// File type detection from the first bytes of a file.
//
// The browser-declared type cannot be trusted: any client can send
// `Content-Type: image/jpeg` with arbitrary bytes. The magic bytes below are
// what the file actually is, so the stored type and the stored content can
// never disagree.

export const PDF_TYPE = "application/pdf";
export const JPEG_TYPE = "image/jpeg";
export const PNG_TYPE = "image/png";

// The formats the app supports. This set is deliberately closed: no other
// format is accepted, whatever the browser claims.
export const ALLOWED_UPLOAD_TYPES: readonly string[] = [PDF_TYPE, JPEG_TYPE, PNG_TYPE];

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false;
  return signature.every((byte, index) => bytes[index] === byte);
}

/**
 * The real type of a file, read from its first bytes.
 * Returns null when the content matches no supported format.
 */
export function sniffFileType(bytes: Uint8Array): string | null {
  if (startsWith(bytes, PDF_SIGNATURE)) return PDF_TYPE;
  if (startsWith(bytes, PNG_SIGNATURE)) return PNG_TYPE;
  if (startsWith(bytes, JPEG_SIGNATURE)) return JPEG_TYPE;
  return null;
}
