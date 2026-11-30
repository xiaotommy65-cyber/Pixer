import { encodeRgbaToZlibB64 } from '../ecs/EcsCustomSpriteCompiler.ts';
import type { EcsCustomSpriteDef, EcsPrefabDef } from '../ecs/EcsProjectSchema.ts';
import type { EcsMapLayerName, EcsTileDef } from '../ecs/EcsTilemapTypes.ts';
import { hexToRgb01Into, linearRgbToOklab, linearToSrgb, oklabToLinearRgbGamut, srgbToLinear } from '../math/ColorMath.ts';
import { sanitizeInteropId, sliceRgbaRect, type DecodedPngImage } from './InteropTypes.ts';
import { detectEmissiveLightFromRgba } from './PixelForgeBakeProfiles.ts';
import { encodeRgbaToPng } from './PngDecoder.ts';

export type HumanAssetOrigin = 'human_cc0' | 'human_custom';

export interface HumanCellTagSpec {
  id?: string; name?: string; role?: string; tags?: string[];
  createTileLayer?: EcsMapLayerName; solid?: boolean; createPrefab?: boolean;
}

export interface HumanSheetSliceOptions {
  packId: string; tileWidth: number; tileHeight: number;
  margin?: number; spacing?: number; skipEmpty?: boolean; maxCells?: number;
  origin?: HumanAssetOrigin;
  softGrade?: { paletteHex: readonly string[]; strength: number };
  cellTags?: Record<number, HumanCellTagSpec>;
  tileIdStart?: number;
}

export interface HumanInferredPbr { roughness: number; metallic: number; emissive: number; }

export interface HumanSlicedCell {
  index: number; col: number; row: number; spriteId: string;
  width: number; height: number; opaqueRatio: number; inferredPbr: HumanInferredPbr;
  role?: string; tags?: string[];
}

export interface HumanSheetSliceResult {
  packId: string; origin: HumanAssetOrigin; tileWidth: number; tileHeight: number;
  gridCols: number; gridRows: number;
  cells: HumanSlicedCell[]; customSprites: EcsCustomSpriteDef[];
  tileDefs: EcsTileDef[]; prefabs: EcsPrefabDef[];
  semanticIndex: Record<string, { role: string; tags?: string[]; origin?: string }>;
  contactSheetPng: Uint8Array; warnings: string[];
}

export interface ContactSheetCellInput { index: number; width: number; height: number; rgba: Uint8Array; }
export interface ContactSheetOptions { maxWidth?: number; scale?: number; padding?: number; }

const INV_255 = 1 / 255;
const MAX_ALLOWED_CELLS = 128;
const MIN_TILE_DIM = 8;
const MAX_TILE_DIM = 256;
const OPAQUE_ALPHA = 16;

// Built-in 3x5 bitmap font for '0'..'9' (row-major 15-bit masks, bit 14 = top-left)
const DIGIT_3X5: readonly number[] = [
  0b111_101_101_101_111, 0b010_110_010_010_111, 0b111_001_111_100_111,
  0b111_001_111_001_111, 0b101_101_111_001_001, 0b111_100_111_001_111,
  0b111_100_111_101_111, 0b111_001_001_010_010, 0b111_101_111_101_111,
  0b111_101_111_001_111,
];

const PREFAB_ROLES: ReadonlySet<string> = new Set(['hero_idle', 'enemy', 'light_prop', 'prop', 'furniture']);

/**
 * Gently shifts opaque pixel Oklab (L, a, b) toward nearest target palette color by `strength` (0..0.55)
 * 1:1 per pixel with ZERO resizing and ZERO dithering, preserving silhouettes and sub-pixel anti-aliasing.
 */
export function gradeRgbaSoftOklab(
  rgba: Uint8Array, width: number, height: number, paletteHex: readonly string[], strength = 0,
): Uint8Array {
  const pixelCount = Math.max(1, Math.floor(width)) * Math.max(1, Math.floor(height));
  const out = new Uint8Array(pixelCount * 4);
  out.set(rgba.subarray(0, Math.min(out.length, rgba.length)));
  const s = Number.isFinite(strength) ? Math.max(0, Math.min(0.55, strength)) : 0;
  if (s <= 0 || paletteHex.length === 0) return out;

  const palCount = paletteHex.length;
  const palLab = new Float32Array(palCount * 3);
  const tmp = new Float32Array(3);
  for (let i = 0; i < palCount; i++) {
    hexToRgb01Into(paletteHex[i], tmp, 0);
    linearRgbToOklab(srgbToLinear(tmp[0]), srgbToLinear(tmp[1]), srgbToLinear(tmp[2]), palLab, i * 3);
  }
  for (let i = 0; i < pixelCount; i++) {
    const off = i * 4;
    const alpha = out[off + 3];
    if (alpha === 0) continue;
    linearRgbToOklab(srgbToLinear(out[off] * INV_255), srgbToLinear(out[off + 1] * INV_255), srgbToLinear(out[off + 2] * INV_255), tmp, 0);
    const pL = tmp[0], pa = tmp[1], pb = tmp[2];
    let bestIdx = 0, bestD2 = Number.POSITIVE_INFINITY;
    for (let k = 0; k < palCount; k++) {
      const po = k * 3;
      const dL = pL - palLab[po], da = pa - palLab[po + 1], db = pb - palLab[po + 2];
      const d2 = dL * dL + da * da + db * db;
      if (d2 < bestD2) { bestD2 = d2; bestIdx = k; }
    }
    const po = bestIdx * 3;
    oklabToLinearRgbGamut(pL + (palLab[po] - pL) * s, pa + (palLab[po + 1] - pa) * s, pb + (palLab[po + 2] - pb) * s, tmp, 0);
    out[off] = Math.max(0, Math.min(255, Math.round(linearToSrgb(tmp[0]) * 255)));
    out[off + 1] = Math.max(0, Math.min(255, Math.round(linearToSrgb(tmp[1]) * 255)));
    out[off + 2] = Math.max(0, Math.min(255, Math.round(linearToSrgb(tmp[2]) * 255)));
    out[off + 3] = alpha;
  }
  return out;
}

function fillRect(buf: Uint8Array, bw: number, bh: number, x0: number, y0: number, rw: number, rh: number, r: number, g: number, b: number): void {
  const xEnd = Math.min(bw, x0 + rw), yEnd = Math.min(bh, y0 + rh);
  for (let y = Math.max(0, y0); y < yEnd; y++) {
    for (let x = Math.max(0, x0); x < xEnd; x++) {
      const off = (y * bw + x) * 4;
      buf[off] = r; buf[off + 1] = g; buf[off + 2] = b; buf[off + 3] = 255;
    }
  }
}

function drawBadge(buf: Uint8Array, bw: number, bh: number, x0: number, y0: number, index: number): void {
  const text = String(Math.max(0, Math.floor(index)));
  fillRect(buf, bw, bh, x0, y0, text.length * 4 + 1, 7, 0, 0, 0);
  for (let di = 0; di < text.length; di++) {
    const code = text.charCodeAt(di) - 48;
    const mask = code >= 0 && code <= 9 ? DIGIT_3X5[code] : DIGIT_3X5[0];
    const gx = x0 + 1 + di * 4;
    for (let ry = 0; ry < 5; ry++) {
      const py = y0 + 1 + ry;
      if (py < 0 || py >= bh) continue;
      for (let rx = 0; rx < 3; rx++) {
        if ((mask & (1 << (14 - (ry * 3 + rx)))) === 0) continue;
        const px = gx + rx;
        if (px < 0 || px >= bw) continue;
        const off = (py * bw + px) * 4;
        buf[off] = 250; buf[off + 1] = 204; buf[off + 2] = 21; buf[off + 3] = 255;
      }
    }
  }
}

/**
 * Renders sliced cells onto a dark-slate numbered contact sheet PNG (`#111827` bg, `#334155` borders,
 * 2x nearest-neighbor preview capped <= 1024px wide, `#facc15` yellow-on-black 3x5 index badges).
 */
export function renderNumberedContactSheetPng(
  cells: readonly ContactSheetCellInput[], opts?: ContactSheetOptions,
): Uint8Array {
  const maxWidth = Math.max(64, Math.min(1024, Math.floor(opts?.maxWidth ?? 1024)));
  const pad = Math.max(2, Math.min(16, Math.floor(opts?.padding ?? 4)));
  if (cells.length === 0) {
    const empty = new Uint8Array(64 * 32 * 4);
    fillRect(empty, 64, 32, 0, 0, 64, 32, 17, 24, 39);
    return encodeRgbaToPng(empty, 64, 32);
  }

  let maxCellW = 8, maxCellH = 8;
  for (const c of cells) {
    if (c.width > maxCellW) maxCellW = c.width;
    if (c.height > maxCellH) maxCellH = c.height;
  }
  let scale = Math.max(1, Math.min(4, Math.floor(opts?.scale ?? 2)));
  while (scale > 1 && maxCellW * scale + 2 + pad * 2 > maxWidth) scale--;
  const computeGrid = (sc: number) => {
    const sw = maxCellW * sc + 2, sh = maxCellH * sc + 2;
    const cols = Math.max(1, Math.min(cells.length, Math.floor((maxWidth - pad) / (sw + pad))));
    return { slotW: sw, slotH: sh, gridCols: cols, gridRows: Math.ceil(cells.length / cols) };
  };
  let layout = computeGrid(scale);
  while (scale > 1 && pad + layout.gridRows * (layout.slotH + pad) > 2048) layout = computeGrid(--scale);

  const { slotW, slotH, gridCols, gridRows } = layout;
  const sheetW = Math.min(maxWidth, pad + gridCols * (slotW + pad));
  const sheetH = Math.min(4096, pad + gridRows * (slotH + pad));
  const canvas = new Uint8Array(sheetW * sheetH * 4);
  fillRect(canvas, sheetW, sheetH, 0, 0, sheetW, sheetH, 17, 24, 39);

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const x0 = pad + (i % gridCols) * (slotW + pad);
    const y0 = pad + Math.floor(i / gridCols) * (slotH + pad);
    if (y0 + slotH > sheetH) break;
    fillRect(canvas, sheetW, sheetH, x0, y0, slotW, slotH, 51, 65, 85);
    fillRect(canvas, sheetW, sheetH, x0 + 1, y0 + 1, slotW - 2, slotH - 2, 17, 24, 39);

    const drawW = Math.min(slotW - 2, cell.width * scale);
    const drawH = Math.min(slotH - 2, cell.height * scale);
    const offX = x0 + 1 + Math.floor((slotW - 2 - drawW) * 0.5);
    const offY = y0 + 1 + Math.floor((slotH - 2 - drawH) * 0.5);
    for (let dy = 0; dy < drawH; dy++) {
      const sy = Math.min(cell.height - 1, Math.floor(dy / scale));
      for (let dx = 0; dx < drawW; dx++) {
        const sx = Math.min(cell.width - 1, Math.floor(dx / scale));
        const sOff = (sy * cell.width + sx) * 4;
        const sa = cell.rgba[sOff + 3] ?? 0;
        if (sa === 0) continue;
        const dOff = ((offY + dy) * sheetW + (offX + dx)) * 4;
        if (sa === 255) {
          canvas[dOff] = cell.rgba[sOff]; canvas[dOff + 1] = cell.rgba[sOff + 1]; canvas[dOff + 2] = cell.rgba[sOff + 2];
        } else {
          const inv = 255 - sa;
          canvas[dOff] = Math.round((cell.rgba[sOff] * sa + canvas[dOff] * inv) * INV_255);
          canvas[dOff + 1] = Math.round((cell.rgba[sOff + 1] * sa + canvas[dOff + 1] * inv) * INV_255);
          canvas[dOff + 2] = Math.round((cell.rgba[sOff + 2] * sa + canvas[dOff + 2] * inv) * INV_255);
        }
        canvas[dOff + 3] = 255;
      }
    }
    drawBadge(canvas, sheetW, sheetH, x0 + 1, y0 + 1, cell.index);
  }
  return encodeRgbaToPng(canvas, sheetW, sheetH);
}

function inferCellPbr(rgba: Uint8Array, w: number, h: number, role?: string): HumanInferredPbr {
  let opaque = 0, sumSat = 0, sumLuma = 0, sumLumaSq = 0;
  for (let i = 0; i < w * h; i++) {
    const off = i * 4;
    if ((rgba[off + 3] ?? 0) < OPAQUE_ALPHA) continue;
    opaque++;
    const r = rgba[off] * INV_255, g = rgba[off + 1] * INV_255, b = rgba[off + 2] * INV_255;
    const maxC = Math.max(r, g, b);
    sumSat += maxC > 0 ? (maxC - Math.min(r, g, b)) / maxC : 0;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sumLuma += luma; sumLumaSq += luma * luma;
  }
  const meanSat = opaque > 0 ? sumSat / opaque : 0;
  const meanLuma = opaque > 0 ? sumLuma / opaque : 0;
  const lumaStd = opaque > 0 ? Math.sqrt(Math.max(0, sumLumaSq / opaque - meanLuma * meanLuma)) : 0;
  const lightProbe = detectEmissiveLightFromRgba(rgba, w, h);
  const isMetal = meanSat < 0.24 && lumaStd > 0.16;
  const metallic = Number((isMetal ? Math.min(0.8, 0.35 + lumaStd * 1.4) : Math.min(0.2, lumaStd * 0.45)).toFixed(2));
  const roughness = Number(Math.max(0.22, Math.min(0.88, 0.78 - metallic * 0.45 - lightProbe.brightRatio * 0.2)).toFixed(2));
  const emissive = role === 'light_prop'
    ? Number(Math.max(0.55, Math.min(1, lightProbe.emissive)).toFixed(2))
    : lightProbe.brightRatio >= 0.18 ? Number(Math.min(0.65, lightProbe.brightRatio * 1.5).toFixed(2)) : 0;
  return { roughness, metallic, emissive };
}

function buildPrefabForCell(
  spriteId: string, displayName: string, tileW: number, tileH: number,
  rgba: Uint8Array, pbr: HumanInferredPbr, tag?: HumanCellTagSpec,
): EcsPrefabDef {
  const role = tag?.role;
  const isLightProp = role === 'light_prop';
  const detectedLight = isLightProp ? detectEmissiveLightFromRgba(rgba, tileW, tileH) : null;
  const colRadius = Math.max(8, Math.round(Math.min(tileW, tileH) * 0.4));
  const emissive = isLightProp && detectedLight ? Math.max(pbr.emissive, detectedLight.emissive) : pbr.emissive;

  const components: EcsPrefabDef['components'] = {
    transform: { x: 0, y: 0, w: tileW, h: tileH },
    sprite: { sprite: spriteId, tint: '#ffffff', castShadow: true, roughness: pbr.roughness, metallic: pbr.metallic, ...(emissive > 0 ? { emissive } : {}) },
    tag: role === 'hero_idle' ? 'hero' : role === 'enemy' ? 'sentinel' : (role ?? 'prop'),
  };
  if (role === 'hero_idle') {
    components.characterMotor2d = { moveSpeed: 128, topDown: true };
    components.health = { hp: 5, maxHp: 5, team: 1 };
  } else if (role === 'enemy') {
    components.health = { hp: 4, maxHp: 4, team: 2 };
    components.collider = { radius: colRadius, damage: 1, hitTag: 'hero' };
  } else if (isLightProp && detectedLight) {
    components.light = { radius: detectedLight.radius, color: detectedLight.color, intensity: detectedLight.intensity, falloffPower: 1.85 };
  } else if (role === 'furniture' || tag?.solid) {
    components.collider = { radius: colRadius, isSolid: true };
  }
  return { id: sanitizeInteropId(`prefab_${spriteId}`, `prefab_${spriteId}`, 56), name: displayName, category: role ?? 'prop', components };
}

/**
 * 1:1 lossless human spritesheet slicer: extracts exact pixel cells without resizing or dithering,
 * applies optional soft Oklab palette grading, infers PBR, emits tileDefs/prefabs, and renders a contact sheet PNG.
 */
export function sliceHumanSpritesheet(image: DecodedPngImage, options: HumanSheetSliceOptions): HumanSheetSliceResult {
  const { tileWidth, tileHeight } = options;
  if (!Number.isInteger(tileWidth) || tileWidth < MIN_TILE_DIM || tileWidth > MAX_TILE_DIM) {
    throw new Error(`tileWidth (${String(tileWidth)}) must be an integer in ${MIN_TILE_DIM}..${MAX_TILE_DIM}`);
  }
  if (!Number.isInteger(tileHeight) || tileHeight < MIN_TILE_DIM || tileHeight > MAX_TILE_DIM) {
    throw new Error(`tileHeight (${String(tileHeight)}) must be an integer in ${MIN_TILE_DIM}..${MAX_TILE_DIM}`);
  }

  const margin = Math.max(0, Math.floor(options.margin ?? 0));
  const spacing = Math.max(0, Math.floor(options.spacing ?? 0));
  const skipEmpty = options.skipEmpty !== false;
  const requestedMax = options.maxCells ?? MAX_ALLOWED_CELLS;
  const maxCells = Math.max(1, Math.min(MAX_ALLOWED_CELLS, Math.floor(requestedMax)));
  const origin: HumanAssetOrigin = options.origin ?? 'human_cc0';
  const packSlug = sanitizeInteropId(options.packId, 'human_pack', 32);
  const warnings: string[] = [];
  if (requestedMax > MAX_ALLOWED_CELLS) warnings.push(`maxCells (${requestedMax}) clamped to strict limit ${MAX_ALLOWED_CELLS}`);

  const stepX = tileWidth + spacing, stepY = tileHeight + spacing;
  const gridCols = image.width >= margin + tileWidth ? Math.floor((image.width - margin + spacing) / stepX) : 0;
  const gridRows = image.height >= margin + tileHeight ? Math.floor((image.height - margin + spacing) / stepY) : 0;

  const cells: HumanSlicedCell[] = [];
  const customSprites: EcsCustomSpriteDef[] = [];
  const tileDefs: EcsTileDef[] = [];
  const prefabs: EcsPrefabDef[] = [];
  const semanticIndex: Record<string, { role: string; tags?: string[]; origin?: string }> = {};
  const contactInputs: ContactSheetCellInput[] = [];
  const usedSpriteIds = new Set<string>();
  const cellPixels = tileWidth * tileHeight;
  let nextTileId = Math.max(300, Math.floor(options.tileIdStart ?? 300));
  let truncated = false;

  for (let row = 0; row < gridRows && !truncated; row++) {
    const sy = margin + row * stepY;
    for (let col = 0; col < gridCols; col++) {
      const gridIndex = row * gridCols + col;
      let cellRgba = sliceRgbaRect(image, margin + col * stepX, sy, tileWidth, tileHeight);
      let opaqueCount = 0;
      for (let i = 0; i < cellPixels; i++) if ((cellRgba[i * 4 + 3] ?? 0) >= OPAQUE_ALPHA) opaqueCount++;
      if (skipEmpty && opaqueCount === 0) continue;
      if (cells.length >= maxCells) {
        warnings.push(`Sheet exceeded maxCells (${maxCells}); remaining cells were omitted`);
        truncated = true;
        break;
      }
      if (options.softGrade && options.softGrade.strength > 0 && options.softGrade.paletteHex.length > 0) {
        cellRgba = gradeRgbaSoftOklab(cellRgba, tileWidth, tileHeight, options.softGrade.paletteHex, options.softGrade.strength);
      }

      const tag = options.cellTags?.[gridIndex];
      let spriteId = sanitizeInteropId(tag?.id ?? `${packSlug}_c${gridIndex}`, `${packSlug}_${gridIndex}`, 56);
      if (usedSpriteIds.has(spriteId)) spriteId = sanitizeInteropId(`${spriteId}_${gridIndex}`, `${packSlug}_${gridIndex}`, 56);
      usedSpriteIds.add(spriteId);

      const displayName = (tag?.name ?? `${packSlug} #${gridIndex}`).trim();
      const inferredPbr = inferCellPbr(cellRgba, tileWidth, tileHeight, tag?.role);
      const tagsCopy = tag?.tags && tag.tags.length > 0 ? [...tag.tags] : undefined;

      cells.push({
        index: gridIndex, col, row, spriteId, width: tileWidth, height: tileHeight,
        opaqueRatio: Number((opaqueCount / cellPixels).toFixed(4)), inferredPbr,
        ...(tag?.role ? { role: tag.role } : {}), ...(tagsCopy ? { tags: tagsCopy } : {}),
      });
      customSprites.push({
        id: spriteId, name: displayName, width: tileWidth, height: tileHeight,
        kind: 'rgba_b64', rgbaB64: encodeRgbaToZlibB64(cellRgba),
      });
      contactInputs.push({ index: gridIndex, width: tileWidth, height: tileHeight, rgba: cellRgba });
      if (tag?.role) semanticIndex[spriteId] = { role: tag.role, ...(tagsCopy ? { tags: tagsCopy } : {}), origin };

      const tileLayer: EcsMapLayerName | undefined =
        tag?.createTileLayer ??
        (tag?.role === 'floor' ? 'ground' : tag?.role === 'wall_top' || tag?.role === 'wall_side' ? 'wall' : undefined);
      if (tileLayer) {
        tileDefs.push({
          id: nextTileId++, name: displayName, layer: tileLayer, sprite: spriteId,
          solid: tag?.solid ?? tileLayer === 'wall',
          ...(tileLayer === 'wall' ? { extrudeH: 28, wallMaterial: 'stone' as const } : {}),
          roughness: inferredPbr.roughness, metallic: inferredPbr.metallic,
          ...(inferredPbr.emissive > 0 ? { emissive: inferredPbr.emissive } : {}),
        });
      }
      if (tag?.createPrefab === true || (tag?.role !== undefined && PREFAB_ROLES.has(tag.role))) {
        prefabs.push(buildPrefabForCell(spriteId, displayName, tileWidth, tileHeight, cellRgba, inferredPbr, tag));
      }
    }
  }

  return {
    packId: packSlug, origin, tileWidth, tileHeight, gridCols, gridRows,
    cells, customSprites, tileDefs, prefabs, semanticIndex,
    contactSheetPng: renderNumberedContactSheetPng(contactInputs), warnings,
  };
}
