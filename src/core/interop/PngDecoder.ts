import { Unzlib, zlibSync } from 'fflate';
import type { DecodedPngImage } from './InteropTypes.ts';

export const MAX_PNG_BYTES = 16 * 1024 * 1024;
export const MAX_PNG_DIMENSION = 4096;
export const MAX_PNG_PIXELS = 4096 * 4096;

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHUNK_IHDR = 0x49484452;
const CHUNK_PLTE = 0x504c5445;
const CHUNK_TRNS = 0x74524e53;
const CHUNK_IDAT = 0x49444154;
const CHUNK_IEND = 0x49454e44;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Returns true when `bytes` begins with the 8-byte PNG file signature. */
export function isPngBytes(bytes: Uint8Array): boolean {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return false;
  return true;
}

function unzlibBounded(compressed: Uint8Array, maxBytes: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const stream = new Unzlib((chunk) => {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new Error(`PNG IDAT decompressed size exceeds expected limit (${maxBytes} bytes)`);
    }
    chunks.push(chunk);
  });
  stream.push(compressed, true);
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unfilterScanline(
  filterType: number,
  src: Uint8Array,
  srcOff: number,
  prev: Uint8Array,
  curr: Uint8Array,
  stride: number,
  bpp: number,
): void {
  if (filterType === 0) {
    curr.set(src.subarray(srcOff, srcOff + stride), 0);
  } else if (filterType === 1) {
    for (let x = 0; x < stride; x++) curr[x] = (src[srcOff + x] + (x >= bpp ? curr[x - bpp] : 0)) & 0xff;
  } else if (filterType === 2) {
    for (let x = 0; x < stride; x++) curr[x] = (src[srcOff + x] + prev[x]) & 0xff;
  } else if (filterType === 3) {
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? curr[x - bpp] : 0;
      curr[x] = (src[srcOff + x] + ((a + prev[x]) >>> 1)) & 0xff;
    }
  } else if (filterType === 4) {
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? curr[x - bpp] : 0;
      const c = x >= bpp ? prev[x - bpp] : 0;
      curr[x] = (src[srcOff + x] + paethPredictor(a, prev[x], c)) & 0xff;
    }
  } else {
    throw new Error(`Unsupported PNG scanline filter type: ${filterType}`);
  }
}

function readSubByte(row: Uint8Array, x: number, bitDepth: number): number {
  const bitPos = x * bitDepth;
  return (row[bitPos >> 3] >>> (8 - bitDepth - (bitPos & 7))) & ((1 << bitDepth) - 1);
}

function expandScanlineToRgba(
  curr: Uint8Array,
  rgba: Uint8Array,
  dstOff: number,
  width: number,
  colorType: number,
  bitDepth: number,
  plte: Uint8Array | null,
  trns: Uint8Array | null,
): void {
  if (colorType === 6) {
    if (bitDepth === 8) {
      rgba.set(curr.subarray(0, width * 4), dstOff);
      return;
    }
    for (let x = 0; x < width; x++) {
      const s = x * 8;
      const d = dstOff + x * 4;
      rgba[d] = curr[s]; rgba[d + 1] = curr[s + 2]; rgba[d + 2] = curr[s + 4]; rgba[d + 3] = curr[s + 6];
    }
    return;
  }
  if (colorType === 2) {
    const hasTrns = trns !== null && trns.byteLength >= 6;
    const tr = hasTrns ? (trns[0] << 8) | trns[1] : -1;
    const tg = hasTrns ? (trns[2] << 8) | trns[3] : -1;
    const tb = hasTrns ? (trns[4] << 8) | trns[5] : -1;
    const step = bitDepth === 16 ? 6 : 3;
    for (let x = 0; x < width; x++) {
      const s = x * step;
      const d = dstOff + x * 4;
      const r = curr[s];
      const g = bitDepth === 16 ? curr[s + 2] : curr[s + 1];
      const b = bitDepth === 16 ? curr[s + 4] : curr[s + 2];
      const match = hasTrns && (bitDepth === 16
        ? ((curr[s] << 8) | curr[s + 1]) === tr && ((curr[s + 2] << 8) | curr[s + 3]) === tg && ((curr[s + 4] << 8) | curr[s + 5]) === tb
        : r === tr && g === tg && b === tb);
      rgba[d] = r; rgba[d + 1] = g; rgba[d + 2] = b; rgba[d + 3] = match ? 0 : 255;
    }
    return;
  }
  if (colorType === 3) {
    const pal = plte!;
    const palCount = Math.floor(pal.byteLength / 3);
    for (let x = 0; x < width; x++) {
      const idx = bitDepth === 8 ? curr[x] : readSubByte(curr, x, bitDepth);
      const d = dstOff + x * 4;
      if (idx < palCount) {
        const p = idx * 3;
        rgba[d] = pal[p]; rgba[d + 1] = pal[p + 1]; rgba[d + 2] = pal[p + 2];
      } else {
        rgba[d] = 0; rgba[d + 1] = 0; rgba[d + 2] = 0;
      }
      rgba[d + 3] = trns !== null && idx < trns.byteLength ? trns[idx] : 255;
    }
    return;
  }
  if (colorType === 0) {
    const hasTrns = trns !== null && trns.byteLength >= 2;
    const tGray = hasTrns ? (trns[0] << 8) | trns[1] : -1;
    const maxVal = (1 << bitDepth) - 1;
    for (let x = 0; x < width; x++) {
      let sample: number;
      let v: number;
      if (bitDepth === 8) {
        sample = curr[x]; v = sample;
      } else if (bitDepth === 16) {
        sample = (curr[x * 2] << 8) | curr[x * 2 + 1]; v = curr[x * 2];
      } else {
        sample = readSubByte(curr, x, bitDepth); v = Math.round((sample * 255) / maxVal);
      }
      const d = dstOff + x * 4;
      rgba[d] = v; rgba[d + 1] = v; rgba[d + 2] = v; rgba[d + 3] = hasTrns && sample === tGray ? 0 : 255;
    }
    return;
  }
  if (colorType === 4) {
    const step = bitDepth === 16 ? 4 : 2;
    const aOff = bitDepth === 16 ? 2 : 1;
    for (let x = 0; x < width; x++) {
      const v = curr[x * step];
      const d = dstOff + x * 4;
      rgba[d] = v; rgba[d + 1] = v; rgba[d + 2] = v; rgba[d + 3] = curr[x * step + aOff];
    }
  }
}

function validateColorAndDepth(colorType: number, bitDepth: number): number {
  const is8or16 = bitDepth === 8 || bitDepth === 16;
  const isSub8 = bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8;
  if (colorType === 0 && (isSub8 || bitDepth === 16)) return 1;
  if (colorType === 2 && is8or16) return 3;
  if (colorType === 3 && isSub8) return 1;
  if (colorType === 4 && is8or16) return 2;
  if (colorType === 6 && is8or16) return 4;
  throw new Error(`Unsupported PNG colorType=${colorType} bitDepth=${bitDepth}`);
}

/**
 * Pure, DOM-free PNG decoder with strict dimension, byte, and zlib-bomb bounds.
 * Supports non-interlaced color types 0 (Gray), 2 (RGB), 3 (Indexed+PLTE+tRNS),
 * 4 (GrayA), and 6 (RGBA) with all 5 PNG scanline filters.
 */
export function decodePngRgba(bytes: Uint8Array): DecodedPngImage {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 33) {
    throw new Error('Invalid PNG: buffer shorter than minimum PNG size');
  }
  if (bytes.byteLength > MAX_PNG_BYTES) {
    throw new Error(`PNG file exceeds MAX_PNG_BYTES (${bytes.byteLength} > ${MAX_PNG_BYTES})`);
  }
  if (!isPngBytes(bytes)) throw new Error('Invalid PNG signature');

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let ihdrSeen = false;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  let totalIdatBytes = 0;

  while (offset + 12 <= bytes.byteLength) {
    const chunkLen = dv.getUint32(offset, false);
    const chunkType = dv.getUint32(offset + 4, false);
    const dataOff = offset + 8;
    if (chunkLen > 0x7fffffff || chunkLen > bytes.byteLength - dataOff - 4) {
      throw new Error(`Truncated or oversized PNG chunk at offset ${offset}`);
    }
    const chunkData = bytes.subarray(dataOff, dataOff + chunkLen);

    if (!ihdrSeen) {
      if (chunkType !== CHUNK_IHDR || chunkLen !== 13) {
        throw new Error('PNG must begin with a valid 13-byte IHDR chunk');
      }
      ihdrSeen = true;
      width = dv.getUint32(dataOff, false);
      height = dv.getUint32(dataOff + 4, false);
      bitDepth = bytes[dataOff + 8];
      colorType = bytes[dataOff + 9];
      if (width < 1 || height < 1 || width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION) {
        throw new Error(`PNG dimensions out of bounds: ${width}x${height} (max ${MAX_PNG_DIMENSION})`);
      }
      if (width * height > MAX_PNG_PIXELS) {
        throw new Error(`PNG pixel count exceeds MAX_PNG_PIXELS (${width * height} > ${MAX_PNG_PIXELS})`);
      }
      if (bytes[dataOff + 10] !== 0 || bytes[dataOff + 11] !== 0) {
        throw new Error(`Unsupported PNG compression=${bytes[dataOff + 10]} or filter=${bytes[dataOff + 11]}`);
      }
      if (bytes[dataOff + 12] !== 0) throw new Error('Interlaced PNG images are not supported');
    } else if (chunkType === CHUNK_PLTE) {
      if (chunkLen === 0 || chunkLen % 3 !== 0 || chunkLen > 768) {
        throw new Error(`Invalid PNG PLTE chunk length: ${chunkLen}`);
      }
      plte = chunkData;
    } else if (chunkType === CHUNK_TRNS) {
      trns = chunkData;
    } else if (chunkType === CHUNK_IDAT) {
      totalIdatBytes += chunkLen;
      if (totalIdatBytes > MAX_PNG_BYTES) throw new Error(`PNG IDAT payload exceeds MAX_PNG_BYTES (${MAX_PNG_BYTES})`);
      idatChunks.push(chunkData);
    } else if (chunkType === CHUNK_IEND) {
      break;
    }
    offset = dataOff + chunkLen + 4;
  }

  if (!ihdrSeen) throw new Error('PNG is missing required IHDR chunk');
  const channels = validateColorAndDepth(colorType, bitDepth);
  if (colorType === 3 && !plte) throw new Error('Indexed PNG is missing required PLTE palette chunk');
  if (idatChunks.length === 0) throw new Error('PNG is missing required IDAT image data');

  let compressed: Uint8Array;
  if (idatChunks.length === 1) {
    compressed = idatChunks[0];
  } else {
    compressed = new Uint8Array(totalIdatBytes);
    let pos = 0;
    for (const c of idatChunks) { compressed.set(c, pos); pos += c.byteLength; }
  }

  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const filterBpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const expectedRawBytes = height * (1 + stride);
  const raw = unzlibBounded(compressed, expectedRawBytes);
  if (raw.byteLength < expectedRawBytes) {
    throw new Error(`PNG IDAT truncated: expected ${expectedRawBytes} raw bytes, got ${raw.byteLength}`);
  }

  const rgba = new Uint8Array(width * height * 4);
  let prevRow = new Uint8Array(stride);
  let currRow = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + stride);
    unfilterScanline(raw[rowOff], raw, rowOff + 1, prevRow, currRow, stride, filterBpp);
    expandScanlineToRgba(currRow, rgba, y * width * 4, width, colorType, bitDepth, plte, trns);
    const tmp = prevRow; prevRow = currRow; currRow = tmp;
  }
  return { width, height, rgba };
}

function buildPngChunk(type: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.byteLength, false);
  dv.setUint32(4, type, false);
  out.set(data, 8);
  dv.setUint32(8 + data.byteLength, crc32(out, 4, 8 + data.byteLength), false);
  return out;
}

/** Encodes an 8-bit RGBA pixel buffer into a valid PNG binary (filter 0 + zlib IDAT + CRC32). */
export function encodeRgbaToPng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`Invalid PNG encode dimensions: ${width}x${height}`);
  }
  if (width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION || width * height > MAX_PNG_PIXELS) {
    throw new Error(`PNG encode dimensions exceed limits: ${width}x${height}`);
  }
  const rowBytes = width * 4;
  if (!(rgba instanceof Uint8Array) || rgba.byteLength < rowBytes * height) {
    throw new Error(`PNG encode RGBA buffer too short (need ${rowBytes * height} bytes)`);
  }

  const raw = new Uint8Array(height * (1 + rowBytes));
  for (let y = 0; y < height; y++) {
    const dst = y * (1 + rowBytes);
    raw[dst] = 0;
    raw.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), dst + 1);
  }
  const ihdrData = new Uint8Array(13);
  const idv = new DataView(ihdrData.buffer);
  idv.setUint32(0, width, false);
  idv.setUint32(4, height, false);
  ihdrData[8] = 8; ihdrData[9] = 6; // 8-bit RGBA

  const ihdr = buildPngChunk(CHUNK_IHDR, ihdrData);
  const idat = buildPngChunk(CHUNK_IDAT, zlibSync(raw, { level: 6 }));
  const iend = buildPngChunk(CHUNK_IEND, new Uint8Array(0));
  const out = new Uint8Array(8 + ihdr.byteLength + idat.byteLength + iend.byteLength);
  out.set(PNG_SIG, 0);
  out.set(ihdr, 8);
  out.set(idat, 8 + ihdr.byteLength);
  out.set(iend, 8 + ihdr.byteLength + idat.byteLength);
  return out;
}
