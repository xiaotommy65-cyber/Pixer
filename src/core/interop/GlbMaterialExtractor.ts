import { base64ToUint8, encodeRgbaToZlibB64 } from '../ecs/EcsCustomSpriteCompiler.ts';
import type { EcsCustomSpriteDef } from '../ecs/EcsProjectSchema.ts';
import { fitRgbaToSpriteBounds, sanitizeInteropId } from './InteropTypes.ts';
import { decodePngRgba, isPngBytes } from './PngDecoder.ts';

export interface GltfTextureInfoDef {
  index: number;
  texCoord?: number;
}

export interface GltfPbrMetallicRoughnessDef {
  baseColorFactor?: number[];
  baseColorTexture?: GltfTextureInfoDef;
  metallicFactor?: number;
  roughnessFactor?: number;
}

export interface GltfMaterialDef {
  name?: string;
  pbrMetallicRoughness?: GltfPbrMetallicRoughnessDef;
  emissiveFactor?: number[];
}

export interface GltfTextureDef {
  source?: number;
  sampler?: number;
}

export interface GltfImageDef {
  uri?: string;
  mimeType?: string;
  bufferView?: number;
  name?: string;
}

export interface GltfMaterialBufferViewRef {
  buffer?: number;
  byteOffset?: number;
  byteLength: number;
}

export interface GltfMaterialRootRef {
  materials?: GltfMaterialDef[];
  textures?: GltfTextureDef[];
  images?: GltfImageDef[];
  bufferViews?: GltfMaterialBufferViewRef[];
}

export interface GlbExtractedMaterial {
  sprite?: EcsCustomSpriteDef;
  tint?: string;
  roughness: number;
  metallic: number;
  emissive: number;
  hasEmbeddedTexture: boolean;
}

const DEFAULT_ROUGHNESS = 0.58;
const DEFAULT_METALLIC = 0.1;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;

function isNonNegativeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function clamp01(v: unknown, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function toHexByte(v: number): string {
  return Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
}

function baseColorFactorToTint(factor: unknown): string | undefined {
  if (!Array.isArray(factor) || factor.length < 3) return undefined;
  const hex = `#${toHexByte(clamp01(factor[0], 1))}${toHexByte(clamp01(factor[1], 1))}${toHexByte(clamp01(factor[2], 1))}`;
  return hex === '#ffffff' ? undefined : hex;
}

function emissiveFactorToScalar(factor: unknown): number {
  if (!Array.isArray(factor) || factor.length < 3) return 0;
  return Math.max(clamp01(factor[0], 0), clamp01(factor[1], 0), clamp01(factor[2], 0));
}

function detectImageFormatLabel(bytes: Uint8Array, mimeType?: string): string {
  if (isPngBytes(bytes)) return 'image/png';
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return typeof mimeType === 'string' && mimeType.trim().length > 0 ? mimeType.trim().toLowerCase() : 'unknown';
}

function extractImageBytesFromBufferView(
  gltf: GltfMaterialRootRef,
  buffers: readonly (Uint8Array | null)[],
  bvIdx: number,
  maxBytes: number,
  warnings: string[],
): Uint8Array | null {
  const bvs = gltf.bufferViews;
  if (!Array.isArray(bvs) || !isNonNegativeInt(bvIdx) || bvIdx >= bvs.length) {
    warnings.push(`GLB image references invalid bufferView[${String(bvIdx)}]; skipped embedded texture`);
    return null;
  }
  const bv = bvs[bvIdx];
  if (!bv || typeof bv !== 'object' || !isNonNegativeInt(bv.byteLength) || bv.byteLength === 0 || bv.byteLength > maxBytes) {
    warnings.push(`GLB image bufferView[${bvIdx}] has invalid or oversized byteLength; skipped embedded texture`);
    return null;
  }
  const bufIdx = bv.buffer ?? 0;
  const bufBytes = isNonNegativeInt(bufIdx) && bufIdx < buffers.length ? buffers[bufIdx] : null;
  if (!bufBytes) {
    warnings.push(`GLB image bufferView[${bvIdx}] references unavailable buffer[${String(bufIdx)}]`);
    return null;
  }
  const bvOff = bv.byteOffset ?? 0;
  if (!isNonNegativeInt(bvOff) || bvOff > bufBytes.byteLength || bv.byteLength > bufBytes.byteLength - bvOff) {
    warnings.push(`GLB image bufferView[${bvIdx}] exceeds buffer bounds; skipped embedded texture`);
    return null;
  }
  return bufBytes.subarray(bvOff, bvOff + bv.byteLength);
}

function extractImageBytesFromDataUri(
  uri: string,
  maxBytes: number,
  warnings: string[],
): { bytes: Uint8Array; mimeType: string } | null {
  if (!uri.startsWith('data:')) {
    warnings.push(`Skipped external GLB texture URI "${uri}" in DOM-free mode`);
    return null;
  }
  const commaIdx = uri.indexOf(',');
  if (commaIdx < 0) {
    warnings.push('Malformed GLB image data URI; skipped embedded texture');
    return null;
  }
  const header = uri.slice(5, commaIdx).toLowerCase();
  const mimeType = header.split(';')[0] ?? '';
  if (!header.includes(';base64')) {
    warnings.push(`Unsupported non-base64 GLB image data URI (${mimeType || 'unknown'}); skipped embedded texture`);
    return null;
  }
  if (mimeType && mimeType !== 'image/png' && mimeType !== 'application/octet-stream') {
    warnings.push(`Unsupported embedded GLB texture format (${mimeType}) in DOM-free mode; only PNG is supported`);
    return null;
  }
  const b64 = uri.slice(commaIdx + 1).trim();
  if (Math.floor((b64.length * 3) / 4) > maxBytes) {
    warnings.push(`GLB embedded image data URI exceeds max size (${maxBytes} bytes); skipped embedded texture`);
    return null;
  }
  const bytes = base64ToUint8(b64);
  if (bytes.byteLength > maxBytes) {
    warnings.push(`GLB embedded image data URI exceeds max size (${maxBytes} bytes); skipped embedded texture`);
    return null;
  }
  return { bytes, mimeType };
}

/**
 * Pure, DOM-free glTF 2.0 material & embedded PNG baseColorTexture extractor.
 * Validates bufferView/data-URI bounds strictly and emits warnings instead of throwing
 * for unsupported image formats (JPEG/WebP/external URIs).
 */
export function extractGlbMaterial(
  gltf: GltfMaterialRootRef,
  buffers: readonly (Uint8Array | null)[],
  materialIndex: number | undefined,
  modelId: string,
  warnings: string[],
  maxBytes = DEFAULT_MAX_BYTES,
): GlbExtractedMaterial {
  const result: GlbExtractedMaterial = {
    roughness: DEFAULT_ROUGHNESS,
    metallic: DEFAULT_METALLIC,
    emissive: 0,
    hasEmbeddedTexture: false,
  };
  const materials = Array.isArray(gltf.materials) ? gltf.materials : [];
  if (!isNonNegativeInt(materialIndex) || materialIndex >= materials.length) return result;
  const mat = materials[materialIndex];
  if (!mat || typeof mat !== 'object') return result;

  const pbr = mat.pbrMetallicRoughness;
  if (pbr && typeof pbr === 'object') {
    const tint = baseColorFactorToTint(pbr.baseColorFactor);
    if (tint) result.tint = tint;
    result.roughness = clamp01(pbr.roughnessFactor, DEFAULT_ROUGHNESS);
    result.metallic = clamp01(pbr.metallicFactor, DEFAULT_METALLIC);
  }
  result.emissive = emissiveFactorToScalar(mat.emissiveFactor);

  const texIdx = pbr?.baseColorTexture?.index;
  if (!isNonNegativeInt(texIdx)) return result;
  const textures = Array.isArray(gltf.textures) ? gltf.textures : [];
  const images = Array.isArray(gltf.images) ? gltf.images : [];
  if (texIdx >= textures.length) {
    warnings.push(`GLB material[${materialIndex}] references invalid texture[${texIdx}]`);
    return result;
  }
  const imgIdx = textures[texIdx]?.source;
  if (!isNonNegativeInt(imgIdx) || imgIdx >= images.length) {
    warnings.push(`GLB texture[${texIdx}] references invalid image source[${String(imgIdx)}]`);
    return result;
  }
  const img = images[imgIdx];
  if (!img || typeof img !== 'object') return result;

  let imgBytes: Uint8Array | null = null;
  let resolvedMime = typeof img.mimeType === 'string' ? img.mimeType.trim().toLowerCase() : '';
  if (img.bufferView !== undefined) {
    imgBytes = extractImageBytesFromBufferView(gltf, buffers, img.bufferView, maxBytes, warnings);
  } else if (typeof img.uri === 'string' && img.uri.length > 0) {
    const uriRes = extractImageBytesFromDataUri(img.uri, maxBytes, warnings);
    if (uriRes) {
      imgBytes = uriRes.bytes;
      if (!resolvedMime) resolvedMime = uriRes.mimeType;
    }
  }
  if (!imgBytes || imgBytes.byteLength === 0) return result;

  if (!isPngBytes(imgBytes) && resolvedMime !== 'image/png') {
    const format = detectImageFormatLabel(imgBytes, resolvedMime);
    warnings.push(`Unsupported embedded GLB texture format (${format}) in DOM-free mode; only PNG is supported`);
    return result;
  }

  try {
    const decoded = decodePngRgba(imgBytes);
    const fitted = fitRgbaToSpriteBounds(decoded.rgba, decoded.width, decoded.height);
    if (fitted.resized) {
      warnings.push(`Resized embedded GLB PNG texture from ${decoded.width}x${decoded.height} to ${fitted.width}x${fitted.height}`);
    }
    const spriteId = sanitizeInteropId(`glb_tex_${modelId}`, 'glb_tex', 56);
    result.sprite = {
      id: spriteId,
      name: img.name && img.name.trim().length > 0 ? img.name.trim() : `${modelId} Texture`,
      width: fitted.width,
      height: fitted.height,
      kind: 'rgba_b64',
      rgbaB64: encodeRgbaToZlibB64(fitted.rgba),
    };
    result.hasEmbeddedTexture = true;
  } catch (err) {
    warnings.push(`Failed to decode embedded GLB PNG texture: ${err instanceof Error ? err.message : String(err)}`);
  }
  return result;
}
