import type { SpriteId } from '../../assets/TextureAtlas.ts';
import { ECS_AUDIO_BGM_KEYS, ECS_AUDIO_SFX_KEYS, ECS_AUDIO_TACTILE_KEYS } from '../ecs/EcsAudioSchema.ts';
import { base64ToUint8 } from '../ecs/EcsCustomSpriteCompiler.ts';
import type { EcsModel3DDef } from '../ecs/EcsModel3D.ts';
import type { EcsProjectV2 } from '../ecs/EcsProjectSchema.ts';
import type { EcsStudioCommand } from '../ecs/EcsStudioSession.ts';
import type { EcsMapLayerName } from '../ecs/EcsTilemapTypes.ts';
import { MAX_GLB_BYTES, parseGlbToModel3D, type GlbImportStats } from '../interop/GlbImporter.ts';
import { pickNextCustomTileId, sanitizeInteropId } from '../interop/InteropTypes.ts';
import {
  buildPixelForgeCommitCommands,
  forgeImageToCustomSprites,
  PIXEL_FORGE_BAKING_PROFILES,
  PIXEL_FORGE_PALETTES,
  type PixelForgeBakingProfileId,
  type PixelForgeOptions,
  type PixelForgePaletteId,
} from '../interop/PixelForgeProcessor.ts';
import { clampPixelForgeDim } from '../interop/PixelForgeQuantizer.ts';
import { decodePngRgba, MAX_PNG_BYTES } from '../interop/PngDecoder.ts';
import type { McpContentBlock, McpToolAnnotations, McpToolDescriptor } from './PixerMcpCatalog.ts';

export type { McpContentBlock, McpToolAnnotations, McpToolDescriptor };
export type AssetFactoryImageProfile = 'sprite' | 'wall_pair' | 'prop_emissive' | 'portrait' | 'tileset';

export interface IngestExternalImageArgs {
  id?: string; name?: string; pngBase64: string; profile?: AssetFactoryImageProfile;
  paletteId?: PixelForgePaletteId; targetWidth?: number; targetHeight?: number;
  sheetCols?: number; sheetRows?: number; registerPrefab?: boolean;
  prefabCategory?: string; tileLayer?: EcsMapLayerName;
}

export interface IngestExternalGlbSpawnArgs {
  entityId?: string; roomId?: string; x?: number; y?: number; z?: number; yaw?: number; tag?: string;
}

export interface IngestExternalGlbArgs {
  glbBase64: string; modelId?: string; name?: string; targetHeightPx?: number;
  spriteId?: string; spawnEntity?: IngestExternalGlbSpawnArgs;
}

export type BuildImageIngestResult =
  | { ok: true; commands: EcsStudioCommand[]; summary: string; warnings: string[]; createdSpriteIds: string[]; animationIds: string[]; prefabId?: string; tileId?: number; tileIds?: number[] }
  | { ok: false; error: string };

export type BuildGlbIngestResult =
  | { ok: true; commands: EcsStudioCommand[]; summary: string; warnings: string[]; modelId: string; extractedSpriteId?: string; spawnedEntityId?: string; stats: GlbImportStats }
  | { ok: false; error: string };

const VALID_PROFILES: readonly AssetFactoryImageProfile[] = ['sprite', 'wall_pair', 'prop_emissive', 'portrait', 'tileset'];
const VALID_PALETTES: readonly PixelForgePaletteId[] = PIXEL_FORGE_PALETTES.map((p) => p.id);
const VALID_TILE_LAYERS: readonly EcsMapLayerName[] = ['ground', 'wall', 'decor'];
const PROFILE_TO_BAKING: Readonly<Record<AssetFactoryImageProfile, PixelForgeBakingProfileId>> = {
  sprite: 'billboard_actor',
  wall_pair: 'wall_top_side',
  prop_emissive: 'emissive_light_prop',
  portrait: 'portrait_160x192',
  tileset: 'custom',
};

const isPlainRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmptyStr = (v: unknown): string | undefined => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined);
const finiteNum = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Pure, DOM-free bounded Base64 decoder rejecting oversized payloads BEFORE decoding. */
export function decodeBoundedBase64(
  raw: string,
  maxBytes: number,
  label: string,
): { ok: true; bytes: Uint8Array } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: `${label} base64 payload must be a string` };
  let payload = raw;
  if (payload.startsWith('data:')) {
    const commaIdx = payload.indexOf(',', 5);
    if (commaIdx < 0 || commaIdx > 128) return { ok: false, error: `Malformed ${label} data URI header` };
    if (!payload.slice(0, commaIdx).toLowerCase().includes(';base64')) {
      return { ok: false, error: `${label} data URI must use base64 encoding` };
    }
    payload = payload.slice(commaIdx + 1);
  }
  const maxB64Chars = Math.ceil(maxBytes / 3) * 4;
  if (payload.length > maxB64Chars * 2) {
    return { ok: false, error: `${label} base64 payload exceeds maximum size (${maxBytes} bytes)` };
  }
  const clean = /\s/.test(payload) ? payload.replace(/\s+/g, '') : payload;
  if (clean.length === 0) return { ok: false, error: `${label} base64 payload is empty` };
  if (clean.length % 4 === 1) return { ok: false, error: `Invalid ${label} base64 length` };
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const estBytes = Math.floor((clean.length * 3) / 4) - pad;
  if (estBytes > maxBytes) {
    return { ok: false, error: `${label} payload exceeds maximum size (${estBytes} > ${maxBytes} bytes)` };
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return { ok: false, error: `Invalid characters in ${label} base64 payload` };
  const bytes = base64ToUint8(clean);
  if (bytes.byteLength > maxBytes) {
    return { ok: false, error: `${label} payload exceeds maximum size (${bytes.byteLength} > ${maxBytes} bytes)` };
  }
  return { ok: true, bytes };
}

function resolveUniqueEntityId(project: EcsProjectV2, baseId: string): string {
  const existing = new Set(project.entities.map((e) => e.id));
  if (!existing.has(baseId)) return baseId;
  for (let i = 1; i <= 999; i++) {
    const candidate = `${baseId}_${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${baseId}_${Date.now().toString(36)}`;
}

function normalizeSheetPrefabId(
  commands: EcsStudioCommand[],
  project: EcsProjectV2,
  primarySpriteId: string,
  baseId: string,
  displayName: string,
): void {
  const primaryPrefabId = sanitizeInteropId(`prefab_${primarySpriteId}`, 'prefab_forged', 48);
  const desiredPrefabId = sanitizeInteropId(`prefab_${baseId}`, 'prefab_forged', 48);
  if (primaryPrefabId === desiredPrefabId) return;
  const createIdx = commands.findIndex((c) => c.type === 'create_prefab' && c.prefab.id === primaryPrefabId);
  if (createIdx < 0) return;
  const prevCmd = commands[createIdx - 1];
  if (prevCmd?.type === 'delete_prefab' && prevCmd.prefabId === primaryPrefabId) commands.splice(createIdx - 1, 1);
  const idx = commands.findIndex((c) => c.type === 'create_prefab' && c.prefab.id === primaryPrefabId);
  if (idx < 0) return;
  const createCmd = commands[idx];
  if (createCmd.type === 'create_prefab') createCmd.prefab = { ...createCmd.prefab, id: desiredPrefabId, name: displayName };
  if (project.prefabs[desiredPrefabId]) commands.splice(idx, 0, { type: 'delete_prefab', prefabId: desiredPrefabId, mode: 'unlink' });
}

/** Pure builder for `ingest_external_image` (shared by MCP and AgentBridge). */
export function buildImageIngestCommands(
  project: EcsProjectV2,
  rawArgs: Record<string, unknown> | IngestExternalImageArgs,
): BuildImageIngestResult {
  const args = rawArgs as Record<string, unknown>;
  if (!nonEmptyStr(args.pngBase64)) return { ok: false, error: 'Expected non-empty "pngBase64" string' };
  const b64 = decodeBoundedBase64(args.pngBase64 as string, MAX_PNG_BYTES, 'PNG');
  if (!b64.ok) return { ok: false, error: b64.error };

  let decoded: { width: number; height: number; rgba: Uint8Array };
  try {
    decoded = decodePngRgba(b64.bytes);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const profileRaw = args.profile === undefined ? 'sprite' : args.profile;
  if (typeof profileRaw !== 'string' || !VALID_PROFILES.includes(profileRaw as AssetFactoryImageProfile)) {
    return { ok: false, error: `Invalid profile "${String(profileRaw)}". Expected: ${VALID_PROFILES.join(', ')}` };
  }
  const profile = profileRaw as AssetFactoryImageProfile;
  const bakingId = PROFILE_TO_BAKING[profile];
  const profileDef = PIXEL_FORGE_BAKING_PROFILES.find((p) => p.id === bakingId) ?? PIXEL_FORGE_BAKING_PROFILES[1];

  let paletteId: PixelForgePaletteId | undefined;
  if (args.paletteId !== undefined) {
    if (typeof args.paletteId !== 'string' || !VALID_PALETTES.includes(args.paletteId as PixelForgePaletteId)) {
      return { ok: false, error: `Invalid paletteId "${String(args.paletteId)}". Expected: ${VALID_PALETTES.join(', ')}` };
    }
    paletteId = args.paletteId as PixelForgePaletteId;
  }

  const warnings: string[] = [];
  const rawW = finiteNum(args.targetWidth, profileDef.targetWidth);
  const rawH = finiteNum(args.targetHeight, profileDef.targetHeight);
  const targetWidth = clampPixelForgeDim(rawW);
  const targetHeight = clampPixelForgeDim(rawH);
  if (rawW !== targetWidth || rawH !== targetHeight) {
    warnings.push(`Clamped target dimensions from ${rawW}x${rawH} to ${targetWidth}x${targetHeight} (allowed 8..256)`);
  }
  const rawCols = Math.round(finiteNum(args.sheetCols, 1));
  const rawRows = Math.round(finiteNum(args.sheetRows, 1));
  const sheetCols = Math.max(1, Math.min(16, rawCols));
  const sheetRows = Math.max(1, Math.min(16, rawRows));
  if (rawCols !== sheetCols || rawRows !== sheetRows) {
    warnings.push(`Clamped sheet grid from ${rawCols}x${rawRows} to ${sheetCols}x${sheetRows} (allowed 1..16)`);
  }

  const baseId = sanitizeInteropId(nonEmptyStr(args.id) ?? nonEmptyStr(args.name) ?? `ext_${profile}`, 'forged_sprite', 48);
  const displayName = nonEmptyStr(args.name) ?? baseId;
  const isTileset = profile === 'tileset';
  const forgeOpts: PixelForgeOptions = {
    id: baseId,
    name: displayName,
    bakingProfile: bakingId,
    targetWidth,
    targetHeight,
    downscaleMode: profileDef.downscaleMode,
    colorMode: profile === 'portrait' && !paletteId ? 'adaptive_kmeans' : 'palette_lock',
    maxColors: profileDef.maxColors,
    paletteId: paletteId ?? 'obsidian_dungeon',
    stripBackground: isTileset ? false : profileDef.stripBackground,
    cropOpaque: isTileset ? false : profileDef.cropOpaque,
    outlineHex: isTileset ? null : profileDef.outlineHex,
    dither: profileDef.dither,
    sheetCols,
    sheetRows,
  };

  const output = forgeImageToCustomSprites(
    { id: baseId, name: displayName, rgba: decoded.rgba, width: decoded.width, height: decoded.height },
    forgeOpts,
  );
  if (isTileset) output.animations.length = 0;

  const registerPrefab = typeof args.registerPrefab === 'boolean' ? args.registerPrefab : isTileset ? false : profileDef.registerPrefab;
  const commands = buildPixelForgeCommitCommands(output, project, {
    registerPrefab,
    prefabCategory: nonEmptyStr(args.prefabCategory) ?? profileDef.prefabCategory,
    registerTileLayer: isTileset ? undefined : profileDef.registerTileLayer,
    tileSolid: profileDef.tileSolid,
    tileExtrudeH: profileDef.tileExtrudeH,
    attachLight: profileDef.attachLight,
  });

  if (registerPrefab && (sheetCols > 1 || sheetRows > 1) && output.sprites.length > 0) {
    normalizeSheetPrefabId(commands, project, output.sprites[0].id, baseId, displayName);
  }

  const tileIds: number[] = [];
  if (isTileset && output.sprites.length > 0) {
    const layer: EcsMapLayerName = typeof args.tileLayer === 'string' && VALID_TILE_LAYERS.includes(args.tileLayer as EcsMapLayerName)
      ? (args.tileLayer as EcsMapLayerName)
      : 'ground';
    if (!project.worldMap) commands.push({ type: 'ensure_world_map', cols: 22, rows: 14, roomName: '主場景' });
    const baseTileId = pickNextCustomTileId(project);
    for (let i = 0; i < output.sprites.length; i++) {
      const sp = output.sprites[i];
      const tid = baseTileId + i;
      tileIds.push(tid);
      commands.push({
        type: 'upsert_tile_def',
        tileDef: {
          id: tid,
          name: sp.name ?? sp.id,
          layer,
          sprite: sp.id,
          solid: layer === 'wall',
          ...(layer === 'wall' ? { extrudeH: 28, wallMaterial: 'stone' as const } : {}),
          roughness: 0.62,
          metallic: 0.12,
        },
      });
    }
  }

  let prefabId: string | undefined;
  let tileId: number | undefined;
  for (const cmd of commands) {
    if (cmd.type === 'create_prefab') prefabId = cmd.prefab.id;
    if (cmd.type === 'upsert_tile_def' && tileId === undefined) tileId = cmd.tileDef.id;
  }

  const createdSpriteIds = output.sprites.map((s) => s.id);
  const animationIds = output.animations.map((a) => a.id);
  return {
    ok: true,
    commands,
    summary: `匯入外部圖片「${displayName}」(${profile} · ${createdSpriteIds.length} 精靈)`,
    warnings,
    createdSpriteIds,
    animationIds,
    ...(prefabId ? { prefabId } : {}),
    ...(tileId !== undefined ? { tileId } : {}),
    ...(tileIds.length > 0 ? { tileIds } : {}),
  };
}

/** Pure builder for `ingest_external_glb` (shared by MCP and AgentBridge). */
export function buildGlbIngestCommands(
  project: EcsProjectV2,
  rawArgs: Record<string, unknown> | IngestExternalGlbArgs,
): BuildGlbIngestResult {
  const args = rawArgs as Record<string, unknown>;
  if (!nonEmptyStr(args.glbBase64)) return { ok: false, error: 'Expected non-empty "glbBase64" string' };
  const b64 = decodeBoundedBase64(args.glbBase64 as string, MAX_GLB_BYTES, 'GLB');
  if (!b64.ok) return { ok: false, error: b64.error };

  const rawH = finiteNum(args.targetHeightPx, 0);
  const targetHeightPx = rawH > 0 ? Math.max(4, Math.min(512, rawH)) : undefined;
  const spriteId = nonEmptyStr(args.spriteId) as SpriteId | undefined;
  let parsed;
  try {
    parsed = parseGlbToModel3D(b64.bytes, {
      ...(nonEmptyStr(args.modelId) ? { modelId: nonEmptyStr(args.modelId) } : {}),
      ...(nonEmptyStr(args.name) ? { name: nonEmptyStr(args.name) } : {}),
      ...(targetHeightPx !== undefined ? { targetHeightPx } : {}),
      ...(spriteId ? { spriteId } : {}),
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const commands: EcsStudioCommand[] = [];
  if (parsed.extractedSprite) commands.push({ type: 'upsert_custom_sprite', sprite: parsed.extractedSprite });
  commands.push({ type: 'upsert_model_3d', model: parsed.model as unknown as EcsModel3DDef });

  let spawnedEntityId: string | undefined;
  if (args.spawnEntity !== undefined) {
    if (!isPlainRecord(args.spawnEntity)) return { ok: false, error: '"spawnEntity" must be an object when provided' };
    const se = args.spawnEntity;
    const reqId = nonEmptyStr(se.entityId);
    const entityId = reqId
      ? sanitizeInteropId(reqId, 'mesh_entity', 56)
      : resolveUniqueEntityId(project, sanitizeInteropId(`mesh_${parsed.model.id}`, 'mesh_entity', 48));
    const roomId = nonEmptyStr(se.roomId) ?? project.worldMap?.startRoomId;
    const bounds = parsed.model.boundsSize ?? [32, 32, 32];
    const w = Math.max(8, Math.min(256, Math.round(bounds[0] || 32)));
    const h = Math.max(8, Math.min(256, Math.round(bounds[1] || 32)));
    const height3d = Math.max(8, Math.min(256, Math.round(bounds[2] || 32)));
    commands.push({
      type: 'spawn_entity',
      entity: {
        id: entityId,
        name: parsed.model.name,
        ...(roomId ? { roomId } : {}),
        components: {
          tag: nonEmptyStr(se.tag) ?? 'prop',
          transform: { x: finiteNum(se.x, 0), y: finiteNum(se.y, 0), w, h },
          spatial3d: { z: finiteNum(se.z, 0), height: height3d, yaw: finiteNum(se.yaw, 0) },
          mesh3d: { modelId: parsed.model.id, castShadow: true },
        },
      },
    });
    spawnedEntityId = entityId;
  }

  return {
    ok: true,
    commands,
    summary: `匯入外部 3D 模型「${parsed.model.name}」(${parsed.model.id})`,
    warnings: parsed.warnings,
    modelId: parsed.model.id,
    ...(parsed.extractedSprite ? { extractedSpriteId: parsed.extractedSprite.id } : {}),
    ...(spawnedEntityId ? { spawnedEntityId } : {}),
    stats: parsed.stats,
  };
}

const ASSET_FACTORY_OUT: Record<string, unknown> = { type: 'object', properties: { ok: { type: 'boolean' } }, additionalProperties: true };

export const ASSET_FACTORY_MCP_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: 'ingest_external_image',
    description: 'Decodes a base64 PNG (<= 16 MiB, <= 4096x4096), runs Pixel Forge Oklab+Bayer4 baking (sprite/wall_pair/prop_emissive/portrait/tileset), and commits atomically in 1 Undo step.',
    annotations: { title: 'Ingest External Image', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['pngBase64'],
      properties: {
        pngBase64: { type: 'string' },
        id: { type: 'string' },
        name: { type: 'string' },
        profile: { type: 'string', enum: [...VALID_PROFILES] },
        paletteId: { type: 'string', enum: [...VALID_PALETTES] },
        targetWidth: { type: 'number', minimum: 8, maximum: 256 },
        targetHeight: { type: 'number', minimum: 8, maximum: 256 },
        sheetCols: { type: 'number', minimum: 1, maximum: 16 },
        sheetRows: { type: 'number', minimum: 1, maximum: 16 },
        registerPrefab: { type: 'boolean' },
        prefabCategory: { type: 'string' },
        tileLayer: { type: 'string', enum: [...VALID_TILE_LAYERS] },
      },
    },
    outputSchema: ASSET_FACTORY_OUT,
  },
  {
    name: 'ingest_external_glb',
    description: 'Decodes a base64 binary GLB v2 (<= 16 MiB, <= 65536 verts), converts Y-Up to Z-Up, extracts embedded PNG texture & PBR params, registers customSprite + model3d, and optionally spawns a 3D entity in 1 Undo step.',
    annotations: { title: 'Ingest External GLB', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['glbBase64'],
      properties: {
        glbBase64: { type: 'string' },
        modelId: { type: 'string' },
        name: { type: 'string' },
        targetHeightPx: { type: 'number', minimum: 4, maximum: 512 },
        spriteId: { type: 'string' },
        spawnEntity: {
          type: 'object',
          properties: { entityId: { type: 'string' }, roomId: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' }, yaw: { type: 'number' }, tag: { type: 'string' } },
        },
      },
    },
    outputSchema: ASSET_FACTORY_OUT,
  },
  {
    name: 'set_audio_manifest',
    description: 'Validates and sets (or merges with merge=true) project.audioManifest for external .opus/.mp3/.m4a CDN/static audio cues.',
    annotations: { title: 'Set Audio Manifest', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['manifest'],
      properties: {
        manifest: { type: 'object', properties: { baseUrl: { type: 'string' }, bgm: { type: 'object', additionalProperties: { type: 'string' } }, sfx: { type: 'object', additionalProperties: { type: 'string' } }, tactile: { type: 'object', additionalProperties: { type: 'string' } } } },
        merge: { type: 'boolean' },
      },
    },
    outputSchema: ASSET_FACTORY_OUT,
  },
  {
    name: 'upsert_audio_cue',
    description: 'Validates safe URL and channel/key, then binds an external audio cue on project.audioManifest in 1 Undo step.',
    annotations: { title: 'Upsert Audio Cue', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['channel', 'key', 'url'],
      properties: {
        channel: { type: 'string', enum: ['sfx', 'bgm', 'tactile'] },
        key: { type: 'string', description: `sfx: ${ECS_AUDIO_SFX_KEYS.join(', ')}; bgm: ${ECS_AUDIO_BGM_KEYS.join(', ')}; tactile: ${ECS_AUDIO_TACTILE_KEYS.join(', ')}.` },
        url: { type: 'string' },
      },
    },
    outputSchema: ASSET_FACTORY_OUT,
  },
  {
    name: 'remove_audio_cue',
    description: 'Removes a single audio cue key from sfx, bgm, or tactile in project.audioManifest in 1 Undo step.',
    annotations: { title: 'Remove Audio Cue', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object',
      required: ['channel', 'key'],
      properties: { channel: { type: 'string', enum: ['sfx', 'bgm', 'tactile'] }, key: { type: 'string' } },
    },
    outputSchema: ASSET_FACTORY_OUT,
  },
  {
    name: 'get_audio_manifest',
    description: 'Returns the active project.audioManifest and allowed channel keys for sfx, bgm, and tactile.',
    annotations: { title: 'Get Audio Manifest', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: ASSET_FACTORY_OUT,
  },
];
