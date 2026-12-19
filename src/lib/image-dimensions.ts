import crypto from 'node:crypto';
import type { PinterestAspectFilter } from '@/types/pinterest';

export interface ImageDimensionInfo {
  width: number;
  height: number;
  format: 'png' | 'jpg' | 'webp';
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const JPEG_SOF_MARKERS = new Set<number>([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function readPngDimensions(buf: Buffer): ImageDimensionInfo | null {
  if (buf.length < 24) return null;
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null;

  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;

  return { width, height, format: 'png' };
}

function readJpegDimensions(buf: Buffer): ImageDimensionInfo | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;

  let offset = 2;
  while (offset < buf.length) {
    // Skip any 0xFF fill bytes
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) return null;

    const marker = buf[offset];
    offset += 1;

    // EOI or SOS: stop scanning
    if (marker === 0xd9 || marker === 0xda) {
      return null;
    }

    // Standalone markers without segment length
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }

    if (offset + 2 > buf.length) return null;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) return null;

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (offset + 7 > buf.length) return null;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width <= 0 || height <= 0) return null;
      return { width, height, format: 'jpg' };
    }

    offset += segLen;
  }

  return null;
}

function readWebpDimensions(buf: Buffer): ImageDimensionInfo | null {
  if (buf.length < 30) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
  if (buf.subarray(8, 12).toString('ascii') !== 'WEBP') return null;

  const chunkType = buf.subarray(12, 16).toString('ascii');

  if (chunkType === 'VP8 ') {
    // Lossy bitstream: frame header start code at bytes 23..25
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
      return null;
    }
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    if (width <= 0 || height <= 0) return null;
    return { width, height, format: 'webp' };
  }

  if (chunkType === 'VP8L') {
    // Lossless bitstream: signature byte 0x2F at offset 20
    if (buf[20] !== 0x2f || buf.length < 25) return null;
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    if (width <= 0 || height <= 0) return null;
    return { width, height, format: 'webp' };
  }

  if (chunkType === 'VP8X') {
    // Extended format: 24-bit LE width-1 at 24..26, height-1 at 27..29
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    if (width <= 0 || height <= 0) return null;
    return { width, height, format: 'webp' };
  }

  return null;
}

export function readImageDimensionsFromBuffer(buf: Buffer): ImageDimensionInfo | null {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  return readPngDimensions(buf) || readJpegDimensions(buf) || readWebpDimensions(buf);
}

export function computeBufferSha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function matchesAspectFilter(
  width: number,
  height: number,
  filter: PinterestAspectFilter
): boolean {
  if (width <= 0 || height <= 0) return false;
  if (filter === 'ALL') return true;
  const ratio = width / height;
  if (filter === 'PORTRAIT') {
    return height / width >= 1.15;
  }
  if (filter === 'LANDSCAPE') {
    return ratio >= 1.15;
  }
  if (filter === 'SQUARE') {
    return ratio >= 0.86 && ratio <= 1.14;
  }
  return true;
}
