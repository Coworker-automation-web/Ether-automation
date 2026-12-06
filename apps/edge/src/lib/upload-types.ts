/** Allow-listed upload types, detected from the bytes themselves; the client's Content-Type is never trusted. */

const startsWith = (b: Uint8Array, sig: number[], at = 0): boolean => sig.every((v, i) => b[at + i] === v);

type Binary = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "application/pdf";
export const TEXT_TYPES = ["text/plain", "text/markdown", "text/csv"] as const;
export const ALLOWED_UPLOAD_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", ...TEXT_TYPES];

function detectBinary(b: Uint8Array): Binary | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(b, [0x47, 0x49, 0x46, 0x38]) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "image/gif";
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  return null;
}

function isPlainText(b: Uint8Array): boolean {
  if (b.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(b);
    return true;
  } catch {
    return false;
  }
}

/** Returns the stored content type, or null when the bytes do not match an allowed type. */
export function resolveUploadType(declared: string, bytes: Uint8Array): string | null {
  const type = declared.split(";")[0]!.trim().toLowerCase();
  if (!ALLOWED_UPLOAD_TYPES.includes(type)) return null;
  if ((TEXT_TYPES as readonly string[]).includes(type)) return isPlainText(bytes) ? type : null;
  return detectBinary(bytes) === type ? type : null;
}

/** Keeps a display name only: no path, control characters or markup-significant characters. */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/^\.+/, "").trim();
  return (cleaned || "upload").slice(0, 120);
}
