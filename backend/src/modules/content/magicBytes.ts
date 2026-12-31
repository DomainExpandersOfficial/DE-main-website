import crypto from 'node:crypto';

export interface InspectedMedia {
  detectedMime: string;
  width: number | null;
  height: number | null;
  sha256: string;
}

function isPng(buf: Buffer): boolean {
  return (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  );
}

function isJpeg(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

function isWebp(buf: Buffer): boolean {
  return (
    buf.length >= 16 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

function isPdf(buf: Buffer): boolean {
  return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

function parsePngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    // SOF0..SOF3 contain frame dimensions.
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) {
      return {
        height: buf.readUInt16BE(offset + 5),
        width: buf.readUInt16BE(offset + 7),
      };
    }
    const len = buf.readUInt16BE(offset + 2);
    if (len < 2) break;
    offset += 2 + len;
  }
  return null;
}

function parseWebpDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  const chunk = buf.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X' && buf.length >= 30) {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return { width, height };
  }
  return null;
}

/**
 * Verifies actual file bytes (OWASP File Upload guidance) rather than trusting client headers.
 */
export function inspectFileBytes(buf: Buffer, expectedMime: string): InspectedMedia | null {
  let detectedMime: string | null = null;
  let dims: { width: number; height: number } | null = null;

  if (isPng(buf)) {
    detectedMime = 'image/png';
    dims = parsePngDimensions(buf);
  } else if (isJpeg(buf)) {
    detectedMime = 'image/jpeg';
    dims = parseJpegDimensions(buf);
  } else if (isWebp(buf)) {
    detectedMime = 'image/webp';
    dims = parseWebpDimensions(buf);
  } else if (isPdf(buf)) {
    detectedMime = 'application/pdf';
  }

  if (!detectedMime || detectedMime !== expectedMime) {
    return null;
  }

  return {
    detectedMime,
    width: dims?.width ?? null,
    height: dims?.height ?? null,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}
