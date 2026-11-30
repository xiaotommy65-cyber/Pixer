import { zlibSync } from 'fflate';

export const ECS_ASSET_ORIGINS = ['human_cc0', 'human_custom', 'procedural', 'ai_static'] as const;
export type AssetOrigin = (typeof ECS_ASSET_ORIGINS)[number];

export const ECS_ASSET_ROLES = [
  'floor', 'wall_top', 'wall_side', 'door', 'hero_idle', 'hero_walk',
  'enemy', 'light_prop', 'prop', 'furniture', 'portrait', 'backdrop',
  'model3d', 'sfx', 'bgm',
] as const;
export type AssetSlotRole = (typeof ECS_ASSET_ROLES)[number];

export const ECS_ASSET_SLOT_STATUSES = ['placeholder', 'generated', 'verified'] as const;
export type AssetSlotStatus = (typeof ECS_ASSET_SLOT_STATUSES)[number];

export const ECS_SPRITE_BEARING_ROLES = [
  'floor', 'wall_top', 'wall_side', 'door', 'hero_idle', 'hero_walk',
  'enemy', 'light_prop', 'prop', 'furniture', 'portrait', 'backdrop',
] as const satisfies readonly AssetSlotRole[];

export interface EcsAssetSlotDef {
  id: string;
  role: AssetSlotRole;
  targetWidth?: number;
  targetHeight?: number;
  expectedOrigin?: AssetOrigin;
  actualOrigin?: AssetOrigin;
  status: AssetSlotStatus;
  tags?: string[];
  notes?: string;
  promptHint?: string;
  linkedSpriteId?: string;
  linkedModelId?: string;
  linkedAudioCue?: string;
}

export interface EcsAssetSpecDef {
  theme: string;
  paletteId?: string;
  customPaletteHex?: string[];
  perspectiveHint?: string;
  lightDirection?: string;
  tileSize: number;
  heroSize?: readonly [number, number];
  slots: Record<string, EcsAssetSlotDef>;
}

export interface EcsGreyboxSpriteDef {
  id: string;
  name?: string;
  width: number;
  height: number;
  kind: 'grid' | 'rgba_b64';
  palette?: string[];
  pixels?: string[];
  rgbaB64?: string;
  origin?: AssetOrigin;
  role?: AssetSlotRole;
  tags?: string[];
}

const ORIGIN_SET: ReadonlySet<string> = new Set(ECS_ASSET_ORIGINS);
const ROLE_SET: ReadonlySet<string> = new Set(ECS_ASSET_ROLES);
const STATUS_SET: ReadonlySet<string> = new Set(ECS_ASSET_SLOT_STATUSES);
const SPRITE_ROLE_SET: ReadonlySet<string> = new Set(ECS_SPRITE_BEARING_ROLES);
const AI_FORBIDDEN_ROLES: ReadonlySet<string> = new Set(['floor', 'wall_top', 'wall_side', 'hero_walk']);
const AI_FORBIDDEN_PROFILES: ReadonlySet<string> = new Set(['wall_pair', 'tileset']);
const ID_RE = /^[a-zA-Z0-9_-]{2,64}$/;
const HEX_RE = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

export function isSpriteBearingRole(role: AssetSlotRole): boolean {
  return SPRITE_ROLE_SET.has(role);
}

export function checkAssetOriginPolicy(opts: {
  origin?: AssetOrigin;
  role?: AssetSlotRole;
  profile?: string;
  frameCount?: number;
}): { ok: true } | { ok: false; reason: string } {
  if (opts.origin !== 'ai_static') return { ok: true };
  if ((opts.role && AI_FORBIDDEN_ROLES.has(opts.role)) || (opts.profile && AI_FORBIDDEN_PROFILES.has(opts.profile))) {
    return { ok: false, reason: 'Anti-Slop policy forbids ai_static for repeating tilesets or walk animations; use human_cc0/human_custom/procedural instead' };
  }
  if ((opts.frameCount ?? 1) > 1) {
    return { ok: false, reason: 'Anti-Slop policy forbids ai_static for multi-frame sprite sheets; use human_cc0/human_custom/Aseprite instead' };
  }
  return { ok: true };
}

export function validateAssetSlot(raw: unknown, label = 'slot'): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [`${label} must be an object`];
  const errors: string[] = [];
  const s = raw as Record<string, unknown>;
  if (typeof s.id !== 'string' || !ID_RE.test(s.id)) errors.push(`${label}.id must match /^[a-zA-Z0-9_-]{2,64}$/`);
  const roleValid = typeof s.role === 'string' && ROLE_SET.has(s.role);
  if (!roleValid) errors.push(`${label}.role '${String(s.role)}' is invalid`);
  if (typeof s.status !== 'string' || !STATUS_SET.has(s.status)) {
    errors.push(`${label}.status '${String(s.status)}' must be 'placeholder', 'generated', or 'verified'`);
  }
  for (const d of ['targetWidth', 'targetHeight'] as const) {
    if (s[d] !== undefined && (!Number.isInteger(s[d]) || (s[d] as number) < 8 || (s[d] as number) > 512)) errors.push(`${label}.${d} must be an integer in 8..512`);
  }
  for (const field of ['expectedOrigin', 'actualOrigin'] as const) {
    const val = s[field];
    if (val === undefined) continue;
    if (typeof val !== 'string' || !ORIGIN_SET.has(val)) errors.push(`${label}.${field} '${String(val)}' is invalid`);
    else if (roleValid) {
      const res = checkAssetOriginPolicy({ origin: val as AssetOrigin, role: s.role as AssetSlotRole });
      if (!res.ok) errors.push(`${label}.${field}: ${res.reason}`);
    }
  }
  if (s.tags !== undefined && (!Array.isArray(s.tags) || s.tags.some((t) => typeof t !== 'string'))) errors.push(`${label}.tags must be an array of strings`);
  for (const k of ['notes', 'promptHint', 'linkedSpriteId', 'linkedModelId', 'linkedAudioCue'] as const) {
    if (s[k] !== undefined && typeof s[k] !== 'string') errors.push(`${label}.${k} must be a string`);
  }
  return errors;
}

export function validateAssetSpec(raw: unknown, label = 'assetSpec'): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [`${label} must be an object`];
  const errors: string[] = [];
  const sp = raw as Record<string, unknown>;
  if (typeof sp.theme !== 'string' || sp.theme.trim().length === 0) errors.push(`${label}.theme must be a non-empty string`);
  if (!Number.isInteger(sp.tileSize) || (sp.tileSize as number) < 8 || (sp.tileSize as number) > 128) errors.push(`${label}.tileSize must be an integer in 8..128`);
  for (const k of ['paletteId', 'perspectiveHint', 'lightDirection'] as const) {
    if (sp[k] !== undefined && typeof sp[k] !== 'string') errors.push(`${label}.${k} must be a string`);
  }
  if (sp.customPaletteHex !== undefined) {
    if (!Array.isArray(sp.customPaletteHex) || sp.customPaletteHex.length === 0 || sp.customPaletteHex.length > 64) {
      errors.push(`${label}.customPaletteHex must be an array of 1..64 hex strings`);
    } else if (sp.customPaletteHex.some((c) => typeof c !== 'string' || !HEX_RE.test(c))) {
      errors.push(`${label}.customPaletteHex entries must be #rrggbb or #rrggbbaa hex strings`);
    }
  }
  if (sp.heroSize !== undefined) {
    const hs = sp.heroSize;
    if (!Array.isArray(hs) || hs.length !== 2 || !Number.isInteger(hs[0]) || !Number.isInteger(hs[1]) || hs[0] < 8 || hs[0] > 256 || hs[1] < 8 || hs[1] > 256) {
      errors.push(`${label}.heroSize must be a [width, height] tuple of integers in 8..256`);
    }
  }
  if (!sp.slots || typeof sp.slots !== 'object' || Array.isArray(sp.slots)) {
    errors.push(`${label}.slots must be a record map`);
  } else {
    for (const [key, val] of Object.entries(sp.slots as Record<string, unknown>)) {
      errors.push(...validateAssetSlot(val, `${label}.slots.${key}`));
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const sid = (val as Record<string, unknown>).id;
        if (typeof sid === 'string' && sid !== key) errors.push(`${label}.slots.${key}.id '${sid}' must match slot key '${key}'`);
      }
    }
  }
  return errors;
}

export function stripAssetSpecPrompts<T extends { assetSpec?: EcsAssetSpecDef }>(project: T): T {
  let cloned: T;
  try { cloned = structuredClone(project); } catch { cloned = JSON.parse(JSON.stringify(project)) as T; }
  if (cloned.assetSpec?.slots) {
    for (const slot of Object.values(cloned.assetSpec.slots)) {
      delete slot.promptHint;
      delete slot.notes;
    }
  }
  return cloned;
}

const ROLE_COLORS: Readonly<Record<AssetSlotRole, readonly [string, string, string]>> = {
  floor: ['#334155', '#475569', '#94a3b8'], wall_top: ['#1e293b', '#3b4b6b', '#cbd5e1'],
  wall_side: ['#3f2e21', '#6b4c35', '#d6b89c'], door: ['#78350f', '#b45309', '#fcd34d'],
  hero_idle: ['#0e7490', '#06b6d4', '#ecfeff'], hero_walk: ['#0f766e', '#14b8a6', '#fef08a'],
  enemy: ['#7f1d1d', '#dc2626', '#fca5a5'], light_prop: ['#92400e', '#f59e0b', '#fef9c3'],
  prop: ['#4c1d95', '#7c3aed', '#ddd6fe'], furniture: ['#5c3a21', '#8b5a2b', '#e6ccb2'],
  portrait: ['#701a75', '#c026d3', '#fae8ff'], backdrop: ['#0f172a', '#1e3a5f', '#38bdf8'],
  model3d: ['#374151', '#6b7280', '#e5e7eb'], sfx: ['#374151', '#6b7280', '#e5e7eb'], bgm: ['#374151', '#6b7280', '#e5e7eb'],
};
const INSET_ROLES: ReadonlySet<AssetSlotRole> = new Set(['hero_idle', 'hero_walk', 'enemy', 'light_prop', 'prop', 'furniture']);
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function sampleGreyboxIndex(x: number, y: number, w: number, h: number, role: AssetSlotRole): number {
  const pad = INSET_ROLES.has(role) && w >= 12 && h >= 12 ? 1 : 0;
  if (x < pad || y < pad || x >= w - pad || y >= h - pad) return 0;
  if (x === pad || y === pad || x === w - 1 - pad || y === h - 1 - pad) return 1;
  const cx = (w - 1) * 0.5, cy = (h - 1) * 0.5, dx = Math.abs(x - cx), dy = Math.abs(y - cy);
  const r = Math.max(2, Math.floor(Math.min(w, h) * 0.25));
  if (role === 'floor') return (x === 2 || x === w - 3) && (y === 2 || y === h - 3) ? 3 : 2;
  if (role === 'wall_top') return y === 2 || y === 3 ? 3 : 2;
  if (role === 'wall_side') return y === Math.floor(h * 0.35) || y === Math.floor(h * 0.7) ? 3 : 2;
  if (role === 'door') return Math.abs(x - Math.floor(w * 0.68)) <= 1 && dy <= 1 ? 3 : 2;
  if (role === 'hero_idle') return dx + dy <= r ? 3 : 2;
  if (role === 'hero_walk') return Math.abs((x - cx) - (y - cy)) <= 1 && dx <= r ? 3 : 2;
  if (role === 'enemy') return Math.abs(dx - dy) <= 1 && dx <= r ? 3 : 2;
  if (role === 'light_prop') return (dx <= 1 && dy <= r) || (dy <= 1 && dx <= r) ? 3 : 2;
  if (role === 'furniture') return Math.abs(y - cy) <= 1 && dx <= r ? 3 : 2;
  if (role === 'portrait') return dx <= Math.max(1, r * 0.65) && Math.abs(y - h * 0.38) <= Math.max(1, r * 0.65) ? 3 : 2;
  if (role === 'backdrop') return Math.abs(y - Math.floor(h * 0.58)) <= 1 ? 3 : 2;
  return dx <= Math.max(1, r - 1) && dy <= Math.max(1, r - 1) ? 3 : 2;
}

function encodeRgbaZlibB64(rgba: Uint8Array): string {
  const bytes = zlibSync(rgba, { level: 6 });
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const t = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(t >>> 18) & 63] + B64[(t >>> 12) & 63] + (i + 1 < bytes.length ? B64[(t >>> 6) & 63] : '=') + (i + 2 < bytes.length ? B64[t & 63] : '=');
  }
  return out;
}

export function buildGreyboxPlaceholderSprite(slot: EcsAssetSlotDef, tileSize: number): EcsGreyboxSpriteDef {
  const fallback = Number.isFinite(tileSize) ? Math.round(tileSize) : 32;
  const w = Math.max(8, Math.min(256, Math.round(slot.targetWidth ?? fallback)));
  const h = Math.max(8, Math.min(256, Math.round(slot.targetHeight ?? fallback)));
  const colors = ROLE_COLORS[slot.role] ?? ROLE_COLORS.prop;
  const id = (slot.linkedSpriteId?.trim() || `gb_${slot.id}`).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  const base = { id, name: `Greybox ${slot.id} (${slot.role})`, width: w, height: h, origin: 'procedural' as const, role: slot.role, ...(slot.tags?.length ? { tags: [...slot.tags] } : {}) };
  if (w <= 32 && h <= 32) {
    const chars = ['.', '1', '2', '3'] as const;
    const pixels = Array.from({ length: h }, (_, y) => Array.from({ length: w }, (__, x) => chars[sampleGreyboxIndex(x, y, w, h, slot.role)]).join(''));
    return { ...base, kind: 'grid', palette: ['transparent', colors[0], colors[1], colors[2]], pixels };
  }
  const toRgba = (hex: string): readonly [number, number, number, number] => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255]; };
  const lut = [[0, 0, 0, 0], toRgba(colors[0]), toRgba(colors[1]), toRgba(colors[2])] as const;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = lut[sampleGreyboxIndex(x, y, w, h, slot.role)];
      const off = (y * w + x) * 4;
      rgba[off] = c[0]; rgba[off + 1] = c[1]; rgba[off + 2] = c[2]; rgba[off + 3] = c[3];
    }
  }
  return { ...base, kind: 'rgba_b64', rgbaB64: encodeRgbaZlibB64(rgba) };
}
