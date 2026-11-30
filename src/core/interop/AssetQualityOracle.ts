import { hexToRgb01Into, linearRgbToOklab, srgbToLinear } from '../math/ColorMath.ts';

export type AssetQualityOrigin = 'human_cc0' | 'human_custom' | 'procedural' | 'ai_static';

export interface AssetQualityOptions {
  sheetCols?: number;
  sheetRows?: number;
  requireTransparency?: boolean;
  checkEdgeClipping?: boolean;
  paletteHex?: readonly string[];
  origin?: AssetQualityOrigin;
  role?: string;
}

export interface AssetQualityReport {
  pass: boolean;
  score: number; // 0..100
  metrics: {
    width: number;
    height: number;
    frameCount: number;
    transparentRatio: number;
    opaqueCoverage: number;
    edgeTouchRatio: number;
    maxCentroidDriftPx: number;
    paletteMeanDeltaE: number | null;
  };
  blockers: string[];
  warnings: string[];
  suggestions: string[];
}

const ALPHA_OPAQUE_THRESHOLD = 16;
const MAX_PALETTE_SAMPLES = 4096;
const MAX_PIXEL_SCAN_BUDGET = 262144;
const INV_255 = 1 / 255;

function roundMetric(value: number, digits = 4): number {
  if (!Number.isFinite(value)) return 0;
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function buildPaletteOklab(paletteHex: readonly string[]): Float32Array {
  const out = new Float32Array(paletteHex.length * 3);
  const rgbTmp = new Float32Array(3);
  for (let i = 0; i < paletteHex.length; i++) {
    hexToRgb01Into(paletteHex[i], rgbTmp, 0);
    linearRgbToOklab(srgbToLinear(rgbTmp[0]), srgbToLinear(rgbTmp[1]), srgbToLinear(rgbTmp[2]), out, i * 3);
  }
  return out;
}

function computePaletteMeanDeltaE(
  rgba: Uint8Array,
  totalPixels: number,
  totalOpaque: number,
  paletteHex: readonly string[],
): number | null {
  if (paletteHex.length === 0 || totalOpaque <= 0) return null;
  const palLab = buildPaletteOklab(paletteHex);
  const palCount = paletteHex.length;
  const okTmp = new Float32Array(3);
  const pixelStep = Math.max(1, Math.ceil(totalPixels / MAX_PIXEL_SCAN_BUDGET));
  const approxOpaque = Math.max(1, Math.ceil(totalOpaque / pixelStep));
  const opaqueStep = Math.max(1, Math.ceil(approxOpaque / MAX_PALETTE_SAMPLES));

  let opaqueSeen = 0;
  let sampled = 0;
  let deltaESum = 0;
  for (let i = 0; i < totalPixels && sampled < MAX_PALETTE_SAMPLES; i += pixelStep) {
    const off = i * 4;
    if ((rgba[off + 3] ?? 0) < ALPHA_OPAQUE_THRESHOLD) continue;
    if (opaqueSeen++ % opaqueStep !== 0) continue;

    linearRgbToOklab(
      srgbToLinear(rgba[off] * INV_255),
      srgbToLinear(rgba[off + 1] * INV_255),
      srgbToLinear(rgba[off + 2] * INV_255),
      okTmp,
      0,
    );
    const pL = okTmp[0];
    const pa = okTmp[1];
    const pb = okTmp[2];
    let bestD2 = Number.POSITIVE_INFINITY;
    for (let k = 0; k < palCount; k++) {
      const po = k * 3;
      const dL = pL - palLab[po];
      const da = pa - palLab[po + 1];
      const db = pb - palLab[po + 2];
      const d2 = dL * dL + da * da + db * db;
      if (d2 < bestD2) bestD2 = d2;
    }
    deltaESum += Math.sqrt(bestD2);
    sampled++;
  }
  return sampled > 0 ? deltaESum / sampled : null;
}

/**
 * Pure, DOM-free quality oracle for single sprites and multi-frame spritesheets.
 * Audits transparency, opaque coverage, edge clipping, centroid drift, and Oklab palette adherence.
 */
export function auditSpriteImageQuality(
  rgba: Uint8Array,
  width: number,
  height: number,
  opts?: AssetQualityOptions,
): AssetQualityReport {
  const safeW = Number.isFinite(width) ? Math.floor(width) : 0;
  const safeH = Number.isFinite(height) ? Math.floor(height) : 0;
  const expectedBytes = safeW > 0 && safeH > 0 ? safeW * safeH * 4 : 0;

  if (safeW <= 0 || safeH <= 0 || !(rgba instanceof Uint8Array) || rgba.byteLength < expectedBytes) {
    return {
      pass: false,
      score: 0,
      metrics: {
        width: Math.max(0, safeW),
        height: Math.max(0, safeH),
        frameCount: 0,
        transparentRatio: 1,
        opaqueCoverage: 0,
        edgeTouchRatio: 0,
        maxCentroidDriftPx: 0,
        paletteMeanDeltaE: null,
      },
      blockers: ['Invalid RGBA image buffer or non-positive dimensions'],
      warnings: [],
      suggestions: ['Provide a valid 8-bit RGBA Uint8Array with length >= width * height * 4'],
    };
  }

  const cols = Math.max(1, Math.min(64, Math.floor(opts?.sheetCols ?? 1)));
  const rows = Math.max(1, Math.min(64, Math.floor(opts?.sheetRows ?? 1)));
  const frameW = Math.max(1, Math.floor(safeW / cols));
  const frameH = Math.max(1, Math.floor(safeH / rows));
  const frameCount = cols * rows;

  let totalGridPixels = 0;
  let totalOpaque = 0;
  let totalBorderPixels = 0;
  let totalBorderOpaque = 0;
  const centroids: Array<{ cx: number; cy: number }> = [];

  for (let r = 0; r < rows; r++) {
    const baseY = r * frameH;
    for (let c = 0; c < cols; c++) {
      const baseX = c * frameW;
      let frameOpaque = 0;
      let sumX = 0;
      let sumY = 0;

      for (let fy = 0; fy < frameH; fy++) {
        const rowOff = (baseY + fy) * safeW + baseX;
        const isRowBorder = fy === 0 || fy === frameH - 1;
        for (let fx = 0; fx < frameW; fx++) {
          const isOpaque = (rgba[(rowOff + fx) * 4 + 3] ?? 0) >= ALPHA_OPAQUE_THRESHOLD;
          if (isRowBorder || fx === 0 || fx === frameW - 1) {
            totalBorderPixels++;
            if (isOpaque) totalBorderOpaque++;
          }
          if (isOpaque) {
            frameOpaque++;
            sumX += fx;
            sumY += fy;
          }
        }
      }

      totalGridPixels += frameW * frameH;
      totalOpaque += frameOpaque;
      if (frameOpaque > 0) centroids.push({ cx: sumX / frameOpaque, cy: sumY / frameOpaque });
    }
  }

  const opaqueCoverage = totalGridPixels > 0 ? totalOpaque / totalGridPixels : 0;
  const transparentRatio = 1 - opaqueCoverage;
  const edgeTouchRatio = totalBorderPixels > 0 ? totalBorderOpaque / totalBorderPixels : 0;

  let maxCentroidDriftPx = 0;
  if (frameCount > 1 && centroids.length > 1) {
    for (let i = 1; i < centroids.length; i++) {
      const drift = Math.hypot(centroids[i].cx - centroids[i - 1].cx, centroids[i].cy - centroids[i - 1].cy);
      if (drift > maxCentroidDriftPx) maxCentroidDriftPx = drift;
    }
  }

  const paletteMeanDeltaE =
    opts?.paletteHex && opts.paletteHex.length > 0
      ? computePaletteMeanDeltaE(rgba, safeW * safeH, totalOpaque, opts.paletteHex)
      : null;

  const blockers: string[] = [];
  const warnings: string[] = [];
  const suggestions: string[] = [];
  let score = 100;

  if (opts?.requireTransparency && transparentRatio < 0.03) {
    blockers.push('Background strip appears failed: image is nearly 100% opaque');
    suggestions.push('Remove the solid background or supply a transparent alpha channel before ingestion');
    score -= 35;
  }
  if (opaqueCoverage < 0.04) {
    blockers.push('Sprite appears nearly empty or blank (opaque coverage < 4%)');
    suggestions.push('Verify frame crop coordinates, alpha threshold, or spritesheet grid dimensions');
    score -= 45;
  } else if (opaqueCoverage < 0.1) {
    warnings.push('Low opaque coverage (< 10%); sprite may appear undersized or over-padded');
    suggestions.push('Tight-crop excess transparent padding around the sprite silhouette');
    score -= 12;
  }
  if (opts?.checkEdgeClipping && edgeTouchRatio > 0.35) {
    warnings.push('Silhouette touches frame edges heavily; head/feet may be clipped');
    suggestions.push('Leave 1-2px breathing room inside frame boundaries to avoid silhouette clipping');
    score -= 15;
  }

  const driftLimit = Math.max(3, Math.min(frameW, frameH) * 0.18);
  if (frameCount > 1 && maxCentroidDriftPx > driftLimit) {
    const detail = `max centroid drift ${maxCentroidDriftPx.toFixed(2)}px exceeds ${driftLimit.toFixed(1)}px`;
    if (opts?.origin === 'ai_static') {
      blockers.push(`Severe animation walk-cycle jitter on ai_static sheet (${detail})`);
      suggestions.push('Replace with a human-authored spritesheet or align frame pivots before slicing');
      score -= 35;
    } else {
      warnings.push(`Consecutive animation frames drift noticeably (${detail})`);
      suggestions.push('Re-center per-frame pivots so character feet remain grounded across frames');
      score -= 15;
    }
  }
  if (paletteMeanDeltaE !== null && paletteMeanDeltaE > 0.22) {
    warnings.push('Colors diverge noticeably from the Style Bible palette');
    suggestions.push('Apply gentle soft Oklab palette grading (strength 0.15-0.35) to harmonize tones');
    score -= 12;
  }

  return {
    pass: blockers.length === 0,
    score: Math.max(0, Math.min(100, Math.round(score))),
    metrics: {
      width: safeW,
      height: safeH,
      frameCount,
      transparentRatio: roundMetric(transparentRatio),
      opaqueCoverage: roundMetric(opaqueCoverage),
      edgeTouchRatio: roundMetric(edgeTouchRatio),
      maxCentroidDriftPx: roundMetric(maxCentroidDriftPx, 3),
      paletteMeanDeltaE: paletteMeanDeltaE !== null ? roundMetric(paletteMeanDeltaE) : null,
    },
    blockers,
    warnings,
    suggestions,
  };
}
