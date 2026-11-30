import { BUILTIN_SPRITE_GRIDS } from '../../assets/AtlasSpritesData.ts';
import { buildCastleSprites } from '../../assets/sprites/CastleSprites.ts';
import { buildHdMaterialSprites } from '../../assets/sprites/HdMaterialSprites.ts';
import {
  checkAssetOriginPolicy,
  ECS_ASSET_ORIGINS,
  ECS_ASSET_ROLES,
  type AssetOrigin,
  type AssetSlotRole,
} from '../ecs/EcsAssetSpec.ts';
import { ECS_AUDIO_BGM_KEYS, ECS_AUDIO_SFX_KEYS, ECS_AUDIO_TACTILE_KEYS, type EcsAudioChannel, type EcsAudioManifestDef } from '../ecs/EcsAudioSchema.ts';
import { ECS_ATTACHABLE_COMPONENTS, ECS_COMMAND_CATALOG, EcsStudioSession, type EcsStudioCommand } from '../ecs/EcsStudioSession.ts';
import { ECS_PROCEDURAL_SPRITE_PATTERNS, getEntityPrefabId, resolveEntityComponents, type EcsComponentBundle, type EcsProjectV2 } from '../ecs/EcsProjectSchema.ts';
import { CASTLE_TILE_REGISTRY } from '../ecs/EcsTilemapTypes.ts';
import { ECS_VOXEL_SHAPES } from '../ecs/EcsVoxelVolume.ts';
import { critiqueCutsceneAesthetics } from './EcsCinematicOracle.ts';
import { runScriptedPlaytest, type EcsKeypointPlaytestPlan } from './EcsPlaytestVerifier.ts';
import { analyzeActionReachability, analyzeWorldMap3DReachability, analyzeWorldMapReachability, observeSceneSemantics, renderRoomAscii, renderRoomSliceAscii, type ReachabilityOptions } from './EcsSpatialOracle.ts';
import { buildGlbIngestCommands, buildImageIngestCommands, decodeBoundedBase64, resolveProjectPaletteHex } from './PixerMcpAssetFactoryTools.ts';
import {
  buildMcpPromptResult, PIXER_MCP_PROMPTS, PIXER_MCP_PROTOCOL_VERSION, PIXER_MCP_RESOURCE_TEMPLATES,
  PIXER_MCP_RESOURCES, PIXER_MCP_SUPPORTED_VERSIONS, PIXER_MCP_TOOLS,
  type McpContentBlock, type McpJsonRpcRequest, type McpJsonRpcResponse, type McpPromptDescriptor,
  type McpPromptGetResult, type McpResourceDescriptor, type McpResourceTemplateDescriptor,
  type McpToolAnnotations, type McpToolDescriptor, type McpToolResult, type McpWorkbenchCameraViewChoice,
  type McpWorkbenchEditLayer, type McpWorkbenchGizmoMode, type McpWorkbenchSliceCutawayMode,
  type McpWorkbenchState, type McpWorkbenchToolId, type PixerMcpBuiltinSummary, type PixerMcpHostHooks,
  type PixerMcpProtocolVersion, type PixerMcpWorkbenchBridge,
} from './PixerMcpCatalog.ts';
import {
  auditSpriteImageQuality, buildAssetPackInstallCommands, buildBuiltinStarterPack, buildInteropStudioCommands,
  decodePngRgba, detectJsonInteropFormat, exportProjectAsAssetPack, MAX_PNG_BYTES, parseLdtkProject, parseTiledMap,
  validateAssetPackManifest, type AssetQualityReport, type BuiltinStarterPackGenre, type DecodedPngImage, type PixerAssetPackGenre,
} from '../interop/index.ts';

export {
  PIXER_MCP_PROMPTS, PIXER_MCP_PROTOCOL_VERSION, PIXER_MCP_RESOURCE_TEMPLATES,
  PIXER_MCP_RESOURCES, PIXER_MCP_SUPPORTED_VERSIONS, PIXER_MCP_TOOLS,
  type McpContentBlock, type McpJsonRpcRequest, type McpJsonRpcResponse, type McpPromptDescriptor,
  type McpPromptGetResult, type McpResourceDescriptor, type McpResourceTemplateDescriptor,
  type McpToolAnnotations, type McpToolDescriptor, type McpToolResult, type McpWorkbenchCameraViewChoice,
  type McpWorkbenchEditLayer, type McpWorkbenchGizmoMode, type McpWorkbenchSliceCutawayMode,
  type McpWorkbenchState, type McpWorkbenchToolId, type PixerMcpBuiltinSummary, type PixerMcpHostHooks,
  type PixerMcpProtocolVersion, type PixerMcpWorkbenchBridge,
};

export interface EcsEntityBoxQuery {
  roomId?: string; minX?: number; maxX?: number; minY?: number; maxY?: number;
  minZ?: number; maxZ?: number; tag?: string; prefabId?: string; component?: string;
}

export interface EcsEntityBoxMatch {
  id: string; tag: string; roomId?: string; x: number; y: number; z: number;
  w: number; h: number; yaw: number; prefabId?: string; components: string[];
}

const VALID_VIEW_MODES: ReadonlySet<string> = new Set(['perspective', 'ortho_top', 'ortho_front', 'ortho_side', 'ortho_iso', 'quad']);
const VALID_CUTAWAY_MODES: ReadonlySet<string> = new Set(['all', 'ghost_above', 'solo_floor']);
const VALID_GIZMO_MODES: ReadonlySet<string> = new Set(['move', 'rotate', 'scale']);
const VALID_EDIT_LAYERS: ReadonlySet<string> = new Set(['ground', 'wall', 'decor', 'voxel3d']);
const VALID_WORKBENCH_TOOLS: ReadonlySet<string> = new Set(['select', 'brush', 'rect', 'fill', 'erase', 'eyedropper', 'stamp', 'pan']);
const VALID_WORKBENCH_ACTIONS: ReadonlySet<string> = new Set([
  'get_state', 'set_selection', 'focus_entity', 'focus_selection', 'set_room', 'set_z_level',
  'set_slice_cutaway', 'set_tool', 'set_gizmo', 'set_layer', 'set_snap', 'set_camera',
  'reset_camera', 'set_view_mode', 'set_sim_running',
]);

let cachedBuiltinSpriteIds: ReadonlySet<string> | null = null;

function getBuiltinSpriteIds(): ReadonlySet<string> {
  if (cachedBuiltinSpriteIds) return cachedBuiltinSpriteIds;
  const ids = new Set<string>(['solid', 'hero_a', 'hero_b', 'boss_ufo', 'slime_king', 'parallax_twilight_bg', ...Object.keys(BUILTIN_SPRITE_GRIDS)]);
  for (const sp of buildHdMaterialSprites()) ids.add(sp.id);
  for (const sp of buildCastleSprites()) ids.add(sp.id);
  cachedBuiltinSpriteIds = ids;
  return ids;
}

function listEntityBoxComponents(c: EcsComponentBundle): string[] {
  const keys: string[] = ['transform'];
  if (c.body2d) keys.push('body2d');
  if (c.sprite) keys.push('sprite');
  if (c.animatorId) keys.push('animator');
  if (c.health) keys.push('health');
  if (c.pathFollower) keys.push('pathFollower');
  if (c.light) keys.push('light');
  if (c.collider) keys.push('collider');
  if (c.rhythmLane) keys.push('rhythmLane');
  if (c.characterMotor2d) keys.push('characterMotor2d');
  if (c.grappleAnchor) keys.push('grappleAnchor');
  if (c.triggerZone) keys.push('triggerZone');
  if (c.verletChain) keys.push('verletChain');
  if (c.spatial3d) keys.push('spatial3d');
  if (c.mesh3d) keys.push('mesh3d');
  if (c.lifetime !== undefined) keys.push('lifetime');
  if (c.scripts && c.scripts.length > 0) keys.push('scripts');
  return keys;
}

const roundBoxCoord = (v: number): number => { const r = Math.round(v * 100) / 100; return r === 0 ? 0 : r; };
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clampZLevel = (raw: unknown): number => (typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(7, Math.floor(raw))) : 0);

/** Pure, DOM-free spatial AABB & metadata entity query shared by MCP (`inspect_scene` / `query_entities_in_box`) and `AgentBridge`. */
export function queryEntitiesInBox(project: EcsProjectV2, filter: EcsEntityBoxQuery = {}): EcsEntityBoxMatch[] {
  const fin = (v: number | undefined): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const str = (v: string | undefined): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
  const [minX, maxX, minY, maxY, minZ, maxZ] = [fin(filter.minX), fin(filter.maxX), fin(filter.minY), fin(filter.maxY), fin(filter.minZ), fin(filter.maxZ)];
  const [roomFilter, tagFilter, prefabFilter, compFilter] = [str(filter.roomId), str(filter.tag), str(filter.prefabId), str(filter.component)];
  const defaultRoomId = project.worldMap?.startRoomId;

  const out: EcsEntityBoxMatch[] = [];
  for (let i = 0; i < project.entities.length; i++) {
    const ent = project.entities[i];
    const entRoomId = ent.roomId ?? defaultRoomId;
    if (roomFilter !== undefined && entRoomId !== roomFilter) continue;
    const pid = getEntityPrefabId(ent);
    if (prefabFilter !== undefined && pid !== prefabFilter) continue;
    const c = resolveEntityComponents(ent, project.prefabs);
    const tag = c.tag ?? 'prop';
    if (tagFilter !== undefined && tag !== tagFilter) continue;

    const x = c.transform.x, y = c.transform.y, w = c.transform.w ?? 16, h = c.transform.h ?? 16;
    const z = c.spatial3d?.z ?? 0, yaw = c.spatial3d?.yaw ?? 0;
    if (minX !== undefined && (w > 0 && !(maxX !== undefined && maxX === minX) ? x + w <= minX : x + w < minX)) continue;
    if (maxX !== undefined && x > maxX) continue;
    if (minY !== undefined && (h > 0 && !(maxY !== undefined && maxY === minY) ? y + h <= minY : y + h < minY)) continue;
    if (maxY !== undefined && y > maxY) continue;
    if ((minZ !== undefined && z < minZ) || (maxZ !== undefined && z > maxZ)) continue;

    const components = listEntityBoxComponents(c);
    if (compFilter !== undefined && !components.includes(compFilter) && !(compFilter === 'animatorId' && Boolean(c.animatorId))) continue;
    out.push({
      id: ent.id, tag, ...(entRoomId ? { roomId: entRoomId } : {}),
      x: roundBoxCoord(x), y: roundBoxCoord(y), z: roundBoxCoord(z),
      w: roundBoxCoord(w), h: roundBoxCoord(h), yaw: roundBoxCoord(yaw),
      ...(pid ? { prefabId: pid } : {}), components,
    });
  }
  return out;
}

function makeToolSuccess(payload: unknown, extraBlocks?: McpContentBlock[]): McpToolResult {
  const textBlock: McpContentBlock = { type: 'text', text: JSON.stringify(payload) };
  return { content: extraBlocks ? [...extraBlocks, textBlock] : [textBlock], structuredContent: payload, isError: false };
}

function makeToolError(message: string, details?: unknown): McpToolResult {
  const payload = { ok: false, error: message, ...(details !== undefined ? { details } : {}) };
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload, isError: true };
}

function extractBoxFilter(args: Record<string, unknown>): EcsEntityBoxQuery {
  const src = isRecord(args.box) ? args.box : args;
  const roomId = typeof src.roomId === 'string' ? src.roomId : typeof args.roomId === 'string' ? args.roomId : undefined;
  return {
    ...(roomId ? { roomId } : {}),
    ...(typeof src.minX === 'number' ? { minX: src.minX } : {}),
    ...(typeof src.maxX === 'number' ? { maxX: src.maxX } : {}),
    ...(typeof src.minY === 'number' ? { minY: src.minY } : {}),
    ...(typeof src.maxY === 'number' ? { maxY: src.maxY } : {}),
    ...(typeof src.minZ === 'number' ? { minZ: src.minZ } : {}),
    ...(typeof src.maxZ === 'number' ? { maxZ: src.maxZ } : {}),
    ...(typeof src.tag === 'string' ? { tag: src.tag } : {}),
    ...(typeof src.prefabId === 'string' ? { prefabId: src.prefabId } : {}),
    ...(typeof src.component === 'string' ? { component: src.component } : {}),
  };
}

/**
 * Pure, DOM-free, zero-dependency Model Context Protocol 2.0 (`2025-11-25`) JSON-RPC 2.0 router
 * backed by `EcsStudioSession`, `EcsSpatialOracle`, `EcsCinematicOracle`, and `EcsPlaytestVerifier`.
 */
export class PixerMcpSession {
  public readonly session: EcsStudioSession;
  private readonly hooks?: PixerMcpHostHooks;

  constructor(projectOrSession: EcsProjectV2 | EcsStudioSession, hooks?: PixerMcpHostHooks) {
    this.session = projectOrSession instanceof EcsStudioSession ? projectOrSession : new EcsStudioSession(projectOrSession);
    this.hooks = hooks;
  }

  private notifyMutated(): void {
    this.hooks?.onProjectMutated?.(this.session.getProject());
  }

  private buildGrammarPayload(): Record<string, unknown> {
    const proj = this.session.getProject();
    const mergedTiles = new Map(CASTLE_TILE_REGISTRY.map((t) => [t.id, t]));
    if (proj.worldMap?.tileDefs) for (const td of proj.worldMap.tileDefs) mergedTiles.set(td.id, td);
    return {
      commands: ECS_COMMAND_CATALOG,
      attachableComponents: [...ECS_ATTACHABLE_COMPONENTS],
      proceduralSpritePatterns: [...ECS_PROCEDURAL_SPRITE_PATTERNS],
      voxelShapes: [...ECS_VOXEL_SHAPES],
      customSprites: this.session.listCustomSprites(),
      models3d: this.session.listModels3D(),
      tiles: Array.from(mergedTiles.values()).map((t) => ({
        id: t.id, name: t.name, layer: t.layer, sprite: t.sprite,
        ...(t.sideSprite ? { sideSprite: t.sideSprite } : {}), solid: t.solid,
        ...(t.hazard ? { hazard: true } : {}), ...(t.extrudeH ? { extrudeH: t.extrudeH } : {}),
        ...(t.renderH ? { renderH: t.renderH } : {}), ...(t.wallMaterial ? { wallMaterial: t.wallMaterial } : {}),
        ...(t.roughness !== undefined ? { roughness: t.roughness } : {}),
        ...(t.metallic !== undefined ? { metallic: t.metallic } : {}),
        ...(t.emissive !== undefined ? { emissive: t.emissive } : {}),
        ...(t.unlockGlobal ? { unlockGlobal: t.unlockGlobal } : {}),
      })),
      audioChannels: { sfx: [...ECS_AUDIO_SFX_KEYS], bgm: [...ECS_AUDIO_BGM_KEYS], tactile: [...ECS_AUDIO_TACTILE_KEYS] },
    };
  }

  private buildAudioPayload(): Record<string, unknown> {
    return {
      ok: true,
      revision: this.session.getRevision(),
      manifest: this.session.getAudioManifest() ?? {},
      allowedKeys: { sfx: [...ECS_AUDIO_SFX_KEYS], bgm: [...ECS_AUDIO_BGM_KEYS], tactile: [...ECS_AUDIO_TACTILE_KEYS] },
    };
  }

  private readResource(uri: string): { ok: true; contents: Array<{ uri: string; mimeType: string; text: string }> } | { ok: false; code: number; message: string } {
    if (uri === 'pixer://grammar') {
      return { ok: true, contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(this.buildGrammarPayload()) }] };
    }
    if (uri === 'pixer://project/semantics') {
      return { ok: true, contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(observeSceneSemantics(this.session.getProject())) }] };
    }
    if (uri === 'pixer://project/audio') {
      return { ok: true, contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(this.buildAudioPayload()) }] };
    }
    const asciiMatch = /^pixer:\/\/room\/([^/]+)\/ascii$/.exec(uri);
    if (asciiMatch) {
      const roomId = decodeURIComponent(asciiMatch[1]);
      const proj = this.session.getProject();
      if (!proj.worldMap?.rooms.some((r) => r.id === roomId)) return { ok: false, code: -32002, message: `Resource not found: ${uri}` };
      const rep = renderRoomAscii(proj, roomId);
      if (!rep.ok) return { ok: false, code: -32002, message: `Resource not found: ${uri}` };
      return { ok: true, contents: [{ uri, mimeType: 'text/plain', text: [`# Room ${rep.roomId} (${rep.roomName}) ${rep.cols}x${rep.rows} tileSize=${rep.tileSize}`, ...rep.lines].join('\n') }] };
    }
    const sliceMatch = /^pixer:\/\/room\/([^/]+)\/slice\/(-?\d+)$/.exec(uri);
    if (sliceMatch) {
      const roomId = decodeURIComponent(sliceMatch[1]);
      const zLevel = Number(sliceMatch[2]);
      const proj = this.session.getProject();
      if (!Number.isInteger(zLevel) || zLevel < 0 || zLevel > 7 || !proj.worldMap?.rooms.some((r) => r.id === roomId)) {
        return { ok: false, code: -32002, message: `Resource not found: ${uri}` };
      }
      const rep = renderRoomSliceAscii(proj, roomId, zLevel);
      if (!rep.ok) return { ok: false, code: -32002, message: `Resource not found: ${uri}` };
      return { ok: true, contents: [{ uri, mimeType: 'text/plain', text: `# Room ${rep.roomId} (${rep.roomName}) slice z=${rep.zLevel} ${rep.cols}x${rep.rows}\n${rep.ascii}` }] };
    }
    return { ok: false, code: -32002, message: `Resource not found: ${uri}` };
  }

  public handleRequest(raw: unknown): McpJsonRpcResponse | null {
    if (!isRecord(raw) || raw.jsonrpc !== '2.0' || typeof raw.method !== 'string') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' } };
    }
    const req = raw as unknown as McpJsonRpcRequest;
    const hasId = req.id !== undefined;
    const id = req.id ?? null;
    if (!hasId && req.method.startsWith('notifications/')) return null;

    switch (req.method) {
      case 'initialize': {
        const reqVer = isRecord(req.params) && typeof req.params.protocolVersion === 'string' ? req.params.protocolVersion : '';
        const protocolVersion = (PIXER_MCP_SUPPORTED_VERSIONS as readonly string[]).includes(reqVer) ? reqVer : PIXER_MCP_PROTOCOL_VERSION;
        return {
          jsonrpc: '2.0', id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false }, prompts: { listChanged: false } },
            serverInfo: { name: 'pixer-ecs-mcp', version: '10.0.0' },
          },
        };
      }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: PIXER_MCP_TOOLS } };
      case 'tools/call': {
        const params = isRecord(req.params) ? req.params : {};
        const name = typeof params.name === 'string' ? params.name : '';
        const args = isRecord(params.arguments) ? params.arguments : {};
        if (!name) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing required tool name' } };
        return { jsonrpc: '2.0', id, result: this.invokeTool(name, args) };
      }
      case 'resources/list':
        return { jsonrpc: '2.0', id, result: { resources: PIXER_MCP_RESOURCES } };
      case 'resources/templates/list':
        return { jsonrpc: '2.0', id, result: { resourceTemplates: PIXER_MCP_RESOURCE_TEMPLATES } };
      case 'resources/read': {
        const uri = isRecord(req.params) && typeof req.params.uri === 'string' ? req.params.uri.trim() : '';
        if (!uri) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing required resource uri' } };
        const res = this.readResource(uri);
        return res.ok ? { jsonrpc: '2.0', id, result: { contents: res.contents } } : { jsonrpc: '2.0', id, error: { code: res.code, message: res.message } };
      }
      case 'prompts/list':
        return { jsonrpc: '2.0', id, result: { prompts: PIXER_MCP_PROMPTS } };
      case 'prompts/get': {
        const params = isRecord(req.params) ? req.params : {};
        const name = typeof params.name === 'string' ? params.name.trim() : '';
        if (!name) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing required prompt name' } };
        const proj = this.session.getProject();
        const result = buildMcpPromptResult(name, isRecord(params.arguments) ? params.arguments : {}, {
          projectId: proj.meta.id, title: proj.meta.title,
          roomIds: (proj.worldMap?.rooms ?? []).map((r) => r.id),
          cutsceneIds: (proj.cutscenes ?? []).map((c) => c.id),
        });
        return result ? { jsonrpc: '2.0', id, result } : { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown prompt: ${name}` } };
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } };
    }
  }

  private handleInspectScene(args: Record<string, unknown>): McpToolResult {
    const mode = typeof args.mode === 'string' ? args.mode : 'semantics';
    const proj = this.session.getProject();
    if (mode === 'semantics') return makeToolSuccess({ mode, ...observeSceneSemantics(proj) });
    if (mode === 'entities_in_box') {
      const entities = queryEntitiesInBox(proj, extractBoxFilter(args));
      return makeToolSuccess({ mode, count: entities.length, entities });
    }
    if (mode === 'room_ascii') return makeToolSuccess({ mode, ...renderRoomAscii(proj, typeof args.roomId === 'string' ? args.roomId : undefined) });
    if (mode === 'room_slice') return makeToolSuccess({ mode, ...renderRoomSliceAscii(proj, typeof args.roomId === 'string' ? args.roomId : undefined, clampZLevel(args.zLevel)) });
    if (mode === 'catalog_summary') {
      return makeToolSuccess({
        mode, revision: this.session.getRevision(), projectId: proj.meta.id, title: proj.meta.title,
        prefabs: this.session.listPrefabs(), customSprites: this.session.listCustomSprites(), models3d: this.session.listModels3D(),
        rooms: (proj.worldMap?.rooms ?? []).map((r) => ({ id: r.id, name: r.name, cols: r.cols, rows: r.rows, voxelCount: r.voxels?.length ?? 0 })),
        cutscenes: (proj.cutscenes ?? []).map((c) => ({ id: c.id, name: c.name, shotCount: c.shots.length })),
        scripts: Object.keys(proj.scripts),
      });
    }
    return makeToolError(`Invalid inspect_scene mode "${mode}"`);
  }

  private handleCaptureViewport(args: Record<string, unknown>): McpToolResult {
    const wb = this.hooks?.workbench?.() ?? null;
    if (!wb || !wb.isMounted()) {
      return makeToolSuccess({
        ok: false, live: false,
        hint: 'No live browser Workstation connected; start Vite dev server and open Pixer Workstation to capture live WebGPU/WebGL2 viewport PNGs.',
      });
    }
    if (typeof args.roomId === 'string' && args.roomId.trim()) wb.setActiveRoom(args.roomId.trim());
    if (typeof args.zLevel === 'number' && Number.isFinite(args.zLevel)) wb.setActiveZLevel(clampZLevel(args.zLevel));
    if (typeof args.viewMode === 'string') {
      if (!VALID_VIEW_MODES.has(args.viewMode)) return makeToolError(`Invalid viewMode "${args.viewMode}"`);
      wb.setViewMode(args.viewMode as McpWorkbenchCameraViewChoice);
    }
    const rawPng = wb.captureViewportPng();
    if (!rawPng) return makeToolSuccess({ ok: false, live: true, hint: 'Live Workstation viewport returned an empty PNG capture.' });
    const commaIdx = rawPng.indexOf(',');
    const base64 = rawPng.startsWith('data:') && commaIdx >= 0 ? rawPng.slice(commaIdx + 1) : rawPng;
    const pad = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
    const byteLength = Math.max(0, Math.floor((base64.length * 3) / 4) - pad);
    const state = wb.getState();
    const meta = {
      ok: true, live: true, mimeType: 'image/png' as const, byteLength,
      roomId: state?.activeRoomId ?? (typeof args.roomId === 'string' ? args.roomId : null),
      viewMode: state?.viewMode ?? (typeof args.viewMode === 'string' ? args.viewMode : null),
    };
    return makeToolSuccess(meta, [{ type: 'image', data: base64, mimeType: 'image/png' }]);
  }

  private handleEditEcs(action: string, args: Record<string, unknown>): McpToolResult {
    if (action === 'command') {
      const cmd = args.command;
      if (!isRecord(cmd) || typeof cmd.type !== 'string') return makeToolError('Expected "command" object with string "type"');
      const res = this.session.dispatch(cmd as unknown as EcsStudioCommand);
      if (res.ok) this.notifyMutated();
      return res.ok ? makeToolSuccess(res) : makeToolError(res.summary, res);
    }
    if (action === 'batch') {
      const cmds = args.commands;
      if (!Array.isArray(cmds) || cmds.length === 0 || !cmds.every((c) => isRecord(c) && typeof c.type === 'string')) {
        return makeToolError('Expected non-empty "commands" array of valid EcsStudioCommand objects');
      }
      const res = this.session.dispatchBatch(cmds as unknown as EcsStudioCommand[], typeof args.label === 'string' ? args.label : undefined);
      if (res.ok) this.notifyMutated();
      return res.ok ? makeToolSuccess(res) : makeToolError(res.summary, res);
    }
    if (action === 'undo' || action === 'redo') {
      const res = action === 'undo' ? this.session.undo() : this.session.redo();
      if (res.ok) this.notifyMutated();
      return res.ok ? makeToolSuccess(res) : makeToolError(res.summary, res);
    }
    return makeToolError(`Invalid edit_ecs action "${action}"`);
  }

  private handleControlWorkbench(args: Record<string, unknown>): McpToolResult {
    const action = typeof args.action === 'string' ? args.action : '';
    if (!VALID_WORKBENCH_ACTIONS.has(action)) return makeToolError(`Invalid control_workbench action "${action}"`);
    const wb = this.hooks?.workbench?.() ?? null;
    if (!wb || !wb.isMounted()) {
      return makeToolSuccess({
        ok: false, live: false, action,
        hint: 'No live browser Workstation connected; start Vite dev server and open Pixer Workstation to control live editor state.',
      });
    }

    let result: unknown = true;
    switch (action) {
      case 'get_state': return makeToolSuccess({ ok: true, live: true, action, state: wb.getState() });
      case 'set_selection':
        if (!Array.isArray(args.entityIds)) return makeToolError('Expected "entityIds" string array');
        result = wb.setSelection(args.entityIds.filter((s): s is string => typeof s === 'string')); break;
      case 'focus_entity':
        if (typeof args.entityId !== 'string' || !args.entityId.trim()) return makeToolError('Expected non-empty "entityId" string');
        result = wb.focusEntity(args.entityId.trim()); break;
      case 'focus_selection': result = wb.focusSelection(); break;
      case 'set_room':
        if (typeof args.roomId !== 'string' || !args.roomId.trim()) return makeToolError('Expected non-empty "roomId" string');
        result = wb.setActiveRoom(args.roomId.trim()); break;
      case 'set_z_level':
        if (typeof args.zLevel !== 'number' || !Number.isFinite(args.zLevel)) return makeToolError('Expected finite numeric "zLevel"');
        result = wb.setActiveZLevel(clampZLevel(args.zLevel)); break;
      case 'set_slice_cutaway':
        if (typeof args.mode !== 'string' || !VALID_CUTAWAY_MODES.has(args.mode)) return makeToolError('Expected "mode" in all | ghost_above | solo_floor');
        result = wb.setSliceCutaway(args.mode as McpWorkbenchSliceCutawayMode); break;
      case 'set_tool':
        if (typeof args.tool !== 'string' || !VALID_WORKBENCH_TOOLS.has(args.tool)) return makeToolError('Invalid workbench "tool"');
        result = wb.setTool(args.tool as McpWorkbenchToolId); break;
      case 'set_gizmo':
        if (typeof args.mode !== 'string' || !VALID_GIZMO_MODES.has(args.mode)) return makeToolError('Expected "mode" in move | rotate | scale');
        result = wb.setGizmoMode(args.mode as McpWorkbenchGizmoMode); break;
      case 'set_layer':
        if (typeof args.layer !== 'string' || !VALID_EDIT_LAYERS.has(args.layer)) return makeToolError('Expected "layer" in ground | wall | decor | voxel3d');
        result = wb.setLayer(args.layer as McpWorkbenchEditLayer); break;
      case 'set_snap':
        if (typeof args.stepPx !== 'number' || !Number.isFinite(args.stepPx)) return makeToolError('Expected finite numeric "stepPx"');
        result = wb.setSnapStep(args.stepPx); break;
      case 'set_camera':
        if (typeof args.x !== 'number' || !Number.isFinite(args.x) || typeof args.y !== 'number' || !Number.isFinite(args.y)) {
          return makeToolError('Expected finite numeric "x" and "y"');
        }
        result = wb.setEditorCamera(args.x, args.y, typeof args.zoom === 'number' && Number.isFinite(args.zoom) ? args.zoom : undefined); break;
      case 'reset_camera': result = wb.resetEditorCamera(); break;
      case 'set_view_mode': {
        const vm = typeof args.viewMode === 'string' ? args.viewMode : typeof args.mode === 'string' ? args.mode : '';
        if (!VALID_VIEW_MODES.has(vm)) return makeToolError('Expected valid "viewMode"');
        result = wb.setViewMode(vm as McpWorkbenchCameraViewChoice); break;
      }
      case 'set_sim_running':
        if (typeof args.running !== 'boolean') return makeToolError('Expected boolean "running"');
        result = wb.setSimRunning(args.running); break;
    }
    return makeToolSuccess({ ok: true, live: true, action, result, state: wb.getState() });
  }

  private handleManageProject(args: Record<string, unknown>): McpToolResult {
    const action = typeof args.action === 'string' ? args.action : '';
    if (action === 'export_json') {
      return makeToolSuccess({ ok: true, action, revision: this.session.getRevision(), project: this.session.getProject() });
    }
    if (action === 'list_builtins') {
      return makeToolSuccess({ ok: true, action, builtins: this.hooks?.listBuiltins ? this.hooks.listBuiltins() : [] });
    }
    if (action === 'load_builtin') {
      const builtinId = typeof args.builtinId === 'string' ? args.builtinId.trim() : '';
      if (!builtinId) return makeToolError('Expected non-empty "builtinId" string');
      if (!this.hooks?.loadBuiltin) return makeToolError('Host does not provide built-in project loading hook');
      const loaded = this.hooks.loadBuiltin(builtinId);
      if (!loaded) return makeToolError(`Unknown built-in project "${builtinId}"`);
      const res = this.session.dispatch({ type: 'load_project', project: loaded });
      if (!res.ok) return makeToolError(res.summary, res);
      this.notifyMutated();
      return makeToolSuccess({ ok: true, action, builtinId, revision: res.revision, projectId: loaded.meta.id, title: loaded.meta.title });
    }
    if (action === 'load_json') {
      if (args.projectJson === undefined) return makeToolError('Expected "projectJson" object or JSON string');
      let parsed: unknown = args.projectJson;
      if (typeof parsed === 'string') {
        try { parsed = JSON.parse(parsed); } catch (err) {
          return makeToolError(`Invalid projectJson string: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (!isRecord(parsed)) return makeToolError('"projectJson" must decode to an EcsProjectV2 object');
      const res = this.session.dispatch({ type: 'load_project', project: parsed as unknown as EcsProjectV2 });
      if (!res.ok) return makeToolError(res.summary, res);
      this.notifyMutated();
      const active = this.session.getProject();
      return makeToolSuccess({ ok: true, action, revision: res.revision, projectId: active.meta.id, title: active.meta.title });
    }
    if (action === 'save_file' || action === 'load_file') {
      const filePath = typeof args.filePath === 'string' ? args.filePath.trim() : '';
      if (!filePath) return makeToolError('Expected non-empty "filePath" string');
      if (action === 'save_file') {
        if (!this.hooks?.saveProjectFile) return makeToolError('save_file is unavailable in this host environment');
        const saved = this.hooks.saveProjectFile(filePath, this.session.getProject());
        return saved.ok ? makeToolSuccess({ ...saved, ok: true, action, revision: this.session.getRevision() }) : makeToolError(saved.error ?? 'Failed to save project file', saved);
      }
      if (!this.hooks?.loadProjectFile) return makeToolError('load_file is unavailable in this host environment');
      const loaded = this.hooks.loadProjectFile(filePath);
      if (!loaded.ok || !loaded.project) return makeToolError(loaded.error ?? 'Failed to load project file', loaded);
      const res = this.session.dispatch({ type: 'load_project', project: loaded.project });
      if (!res.ok) return makeToolError(res.summary, res);
      this.notifyMutated();
      return makeToolSuccess({ ok: true, action, filePath, revision: res.revision, projectId: loaded.project.meta.id, title: loaded.project.meta.title });
    }
    return makeToolError(`Invalid manage_project action "${action}"`);
  }

  private handleAudioAction(action: string, args: Record<string, unknown>): McpToolResult {
    if (action === 'get') return makeToolSuccess(this.buildAudioPayload());
    if (action === 'set') {
      if (!isRecord(args.manifest)) return makeToolError('Expected "manifest" object');
      const res = this.session.dispatch({ type: 'set_audio_manifest', manifest: args.manifest as unknown as EcsAudioManifestDef, merge: args.merge === true });
      if (res.ok) this.notifyMutated();
      return res.ok ? makeToolSuccess({ ...res, manifest: this.session.getAudioManifest() ?? {} }) : makeToolError(res.summary, res);
    }
    if (action === 'upsert_cue') {
      const res = this.session.dispatch({ type: 'upsert_audio_cue', channel: args.channel as EcsAudioChannel, key: typeof args.key === 'string' ? args.key : '', url: typeof args.url === 'string' ? args.url : '' });
      if (res.ok) this.notifyMutated();
      return res.ok ? makeToolSuccess({ ...res, manifest: this.session.getAudioManifest() ?? {} }) : makeToolError(res.summary, res);
    }
    if (action === 'remove_cue') {
      const res = this.session.dispatch({ type: 'remove_audio_cue', channel: args.channel as EcsAudioChannel, key: typeof args.key === 'string' ? args.key : '' });
      if (res.ok) this.notifyMutated();
      return res.ok ? makeToolSuccess({ ...res, manifest: this.session.getAudioManifest() ?? {} }) : makeToolError(res.summary, res);
    }
    return makeToolError(`Invalid manage_audio_manifest action "${action}"`);
  }

  private handleAuditAssets(args: Record<string, unknown> = {}): McpToolResult {
    const proj = this.session.getProject();
    const validSprites = new Set<string>(getBuiltinSpriteIds());
    if (proj.customSprites) for (const id of Object.keys(proj.customSprites)) validSprites.add(id);
    const validModels = new Set<string>(Object.keys(proj.models3d ?? {}));
    const brokenSpriteRefs: Array<{ ownerType: 'entity' | 'prefab' | 'tileDef' | 'model3d'; ownerId: string; spriteId: string }> = [];
    const brokenModelRefs: Array<{ ownerType: 'entity' | 'prefab'; ownerId: string; modelId: string }> = [];

    for (const td of proj.worldMap?.tileDefs ?? []) {
      if (td.sprite && !validSprites.has(td.sprite)) brokenSpriteRefs.push({ ownerType: 'tileDef', ownerId: String(td.id), spriteId: td.sprite });
      if (td.sideSprite && !validSprites.has(td.sideSprite)) brokenSpriteRefs.push({ ownerType: 'tileDef', ownerId: String(td.id), spriteId: td.sideSprite });
    }
    for (const m of Object.values(proj.models3d ?? {})) {
      if (m.rawMesh?.spriteId && !validSprites.has(m.rawMesh.spriteId)) brokenSpriteRefs.push({ ownerType: 'model3d', ownerId: m.id, spriteId: m.rawMesh.spriteId });
      for (const p of m.parts) {
        for (const faceSprite of Object.values(p.faces)) {
          if (faceSprite && !validSprites.has(faceSprite)) brokenSpriteRefs.push({ ownerType: 'model3d', ownerId: m.id, spriteId: faceSprite });
        }
      }
    }
    for (const pref of Object.values(proj.prefabs)) {
      if (pref.components.sprite?.sprite && !validSprites.has(pref.components.sprite.sprite)) brokenSpriteRefs.push({ ownerType: 'prefab', ownerId: pref.id, spriteId: pref.components.sprite.sprite });
      if (pref.components.mesh3d?.modelId && !validModels.has(pref.components.mesh3d.modelId)) brokenModelRefs.push({ ownerType: 'prefab', ownerId: pref.id, modelId: pref.components.mesh3d.modelId });
    }
    for (const ent of proj.entities) {
      const c = resolveEntityComponents(ent, proj.prefabs);
      if (c.sprite?.sprite && !validSprites.has(c.sprite.sprite)) brokenSpriteRefs.push({ ownerType: 'entity', ownerId: ent.id, spriteId: c.sprite.sprite });
      if (c.mesh3d?.modelId && !validModels.has(c.mesh3d.modelId)) brokenModelRefs.push({ ownerType: 'entity', ownerId: ent.id, modelId: c.mesh3d.modelId });
    }

    const audio = proj.audioManifest;
    const cov = (keys: readonly string[], map?: Record<string, string | undefined>) => {
      const boundKeys = keys.filter((k) => typeof map?.[k] === 'string' && map[k]!.trim().length > 0);
      return { bound: boundKeys.length, total: keys.length, boundKeys, missingKeys: keys.filter((k) => !boundKeys.includes(k)) };
    };
    const [sfx, bgm, tactile] = [cov(ECS_AUDIO_SFX_KEYS, audio?.sfx), cov(ECS_AUDIO_BGM_KEYS, audio?.bgm), cov(ECS_AUDIO_TACTILE_KEYS, audio?.tactile)];

    const spec = proj.assetSpec;
    const originBreakdown: Record<string, number> = {};
    const placeholderSlots: Array<{ id: string; role: string; expectedOrigin?: string; linkedSpriteId?: string; suggestedPrompt: string }> = [];
    let totalSlots = 0;
    let verifiedSlots = 0;
    if (spec) {
      for (const slot of Object.values(spec.slots ?? {})) {
        totalSlots++;
        const origKey = slot.actualOrigin ?? 'unassigned';
        originBreakdown[origKey] = (originBreakdown[origKey] ?? 0) + 1;
        if (slot.status === 'verified') {
          verifiedSlots++;
        } else {
          const w = slot.targetWidth ?? spec.tileSize;
          const h = slot.targetHeight ?? spec.tileSize;
          const suggestedPrompt = slot.promptHint?.trim() || `${spec.theme} ${slot.role} (${w}x${h}px${slot.expectedOrigin ? `, origin=${slot.expectedOrigin}` : ''}${spec.perspectiveHint ? `, ${spec.perspectiveHint}` : ''})`;
          placeholderSlots.push({
            id: slot.id, role: slot.role,
            ...(slot.expectedOrigin ? { expectedOrigin: slot.expectedOrigin } : {}),
            ...(slot.linkedSpriteId ? { linkedSpriteId: slot.linkedSpriteId } : {}),
            suggestedPrompt,
          });
        }
      }
    }
    const assetSpecGaps = {
      hasSpec: Boolean(spec),
      ...(spec?.theme ? { theme: spec.theme } : {}),
      ...(spec?.paletteId ? { paletteId: spec.paletteId } : {}),
      totalSlots, verifiedSlots, placeholderSlots, originBreakdown,
    };

    let imageQuality: AssetQualityReport | undefined;
    let originPolicy: { ok: boolean; reason?: string } | undefined;
    if (args.pngBase64 !== undefined) {
      if (typeof args.pngBase64 !== 'string' || !args.pngBase64.trim()) return makeToolError('Expected non-empty "pngBase64" string');
      const b64 = decodeBoundedBase64(args.pngBase64, MAX_PNG_BYTES, 'PNG');
      if (!b64.ok) return makeToolError(b64.error);
      let decoded: { width: number; height: number; rgba: Uint8Array };
      try { decoded = decodePngRgba(b64.bytes); } catch (err) {
        return makeToolError(err instanceof Error ? err.message : String(err));
      }
      const origin = typeof args.origin === 'string' && (ECS_ASSET_ORIGINS as readonly string[]).includes(args.origin)
        ? (args.origin as AssetOrigin) : undefined;
      const role = typeof args.role === 'string' && (ECS_ASSET_ROLES as readonly string[]).includes(args.role)
        ? (args.role as AssetSlotRole) : undefined;
      const sheetCols = typeof args.sheetCols === 'number' && Number.isFinite(args.sheetCols) ? Math.max(1, Math.min(64, Math.floor(args.sheetCols))) : 1;
      const sheetRows = typeof args.sheetRows === 'number' && Number.isFinite(args.sheetRows) ? Math.max(1, Math.min(64, Math.floor(args.sheetRows))) : 1;
      const opaqueRole = role === 'floor' || role === 'wall_top' || role === 'wall_side' || role === 'portrait' || role === 'backdrop';
      const requireTransparency = typeof args.requireTransparency === 'boolean' ? args.requireTransparency : !opaqueRole;
      const checkEdgeClipping = typeof args.checkEdgeClipping === 'boolean' ? args.checkEdgeClipping : requireTransparency;
      const paletteHex = resolveProjectPaletteHex(typeof args.paletteId === 'string' ? args.paletteId : undefined, proj);
      imageQuality = auditSpriteImageQuality(decoded.rgba, decoded.width, decoded.height, {
        sheetCols, sheetRows, requireTransparency, checkEdgeClipping, paletteHex, origin, role,
      });
      originPolicy = checkAssetOriginPolicy({ origin, role, frameCount: sheetCols * sheetRows });
    }

    return makeToolSuccess({
      ok: brokenSpriteRefs.length === 0 && brokenModelRefs.length === 0 && (imageQuality ? imageQuality.pass : true),
      revision: this.session.getRevision(),
      counts: {
        customSprites: Object.keys(proj.customSprites ?? {}).length, models3d: validModels.size,
        tileDefs: proj.worldMap?.tileDefs?.length ?? 0, prefabs: Object.keys(proj.prefabs).length,
        entities: proj.entities.length, animations: proj.animations.length, cutscenes: proj.cutscenes?.length ?? 0,
      },
      brokenSpriteRefs, brokenModelRefs,
      audioCoverage: { hasBaseUrl: Boolean(audio?.baseUrl), sfx, bgm, tactile, totalBound: sfx.bound + bgm.bound + tactile.bound, totalSlots: sfx.total + bgm.total + tactile.total },
      assetSpecGaps,
      ...(imageQuality ? { imageQuality } : {}),
      ...(originPolicy ? { originPolicy } : {}),
    });
  }

  private handleImportMap(args: Record<string, unknown>): McpToolResult {
    const jsonText = typeof args.jsonText === 'string' ? args.jsonText : '';
    if (!jsonText.trim()) return makeToolError('Expected non-empty "jsonText" string containing LDtk or Tiled JSON');
    const rawFmt = typeof args.format === 'string' ? args.format : 'auto';
    const detected = rawFmt === 'auto' ? detectJsonInteropFormat(jsonText) : rawFmt;
    if (detected !== 'ldtk' && detected !== 'tiled') return makeToolError(`Unsupported or unrecognized external map format: ${String(detected)}`);
    const sourceName = typeof args.sourceName === 'string' && args.sourceName.trim() ? args.sourceName.trim() : detected === 'ldtk' ? 'mcp_import.ldtk' : 'mcp_import.tmj';
    const wallExtrudeH = typeof args.wallExtrudeH === 'number' && Number.isFinite(args.wallExtrudeH) ? args.wallExtrudeH : 24;
    try {
      const emptyAssets = new Map<string, DecodedPngImage>();
      const parsed = detected === 'ldtk' ? parseLdtkProject(jsonText, emptyAssets, sourceName, { wallExtrudeH }) : parseTiledMap(jsonText, emptyAssets, sourceName, { wallExtrudeH });
      const cmds = buildInteropStudioCommands(parsed, this.session.getProject(), { replaceWorldMap: args.replaceWorldMap !== false, wallExtrudeH });
      const res = this.session.dispatchBatch(cmds, `外部匯入 ${parsed.sourceName} (${parsed.format})`);
      if (!res.ok) return makeToolError(res.summary, res);
      this.notifyMutated();
      return makeToolSuccess({
        ok: true, revision: res.revision, format: parsed.format, summary: parsed.summary,
        rooms: parsed.rooms.length, tileDefs: parsed.tileDefs.length, portals: parsed.portals.length,
        entities: parsed.entities.length, customSprites: parsed.customSprites.length,
        warnings: parsed.warnings, missingAssetPaths: parsed.missingAssetPaths,
        reachability: analyzeWorldMapReachability(this.session.getProject()),
      });
    } catch (err) {
      return makeToolError(err instanceof Error ? err.message : String(err));
    }
  }

  private handleAssetPackAction(action: string, args: Record<string, unknown>): McpToolResult {
    if (action === 'install') {
      const builtinGenre = args.builtinGenre === 'horror' || args.builtinGenre === 'visual_novel' || args.builtinGenre === 'dungeon' ? (args.builtinGenre as BuiltinStarterPackGenre) : null;
      let pack;
      if (builtinGenre) {
        pack = buildBuiltinStarterPack(builtinGenre);
      } else if (args.packJson !== undefined) {
        let parsedRaw: unknown = args.packJson;
        if (typeof args.packJson === 'string') {
          try { parsedRaw = JSON.parse(args.packJson); } catch (err) {
            return makeToolError(`Invalid packJson string: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        const valid = validateAssetPackManifest(parsedRaw);
        if (!valid.ok) return makeToolError(`Asset pack validation failed: ${valid.errors[0] ?? 'invalid'}`, valid.errors);
        pack = valid.pack;
      } else {
        return makeToolError('Expected either "builtinGenre" or "packJson"');
      }
      const applyAtmosphere = args.applyAtmosphere === true;
      const cmds = buildAssetPackInstallCommands(pack, this.session.getProject(), { applyAtmosphere });
      const res = this.session.dispatchBatch(cmds, `安裝資產包：${pack.name}`);
      if (!res.ok) return makeToolError(res.summary, res);
      this.notifyMutated();
      return makeToolSuccess({
        ok: true, revision: res.revision, packId: pack.id, name: pack.name, genre: pack.genre,
        sprites: pack.sprites.length, tileDefs: pack.tileDefs?.length ?? 0,
        prefabs: pack.prefabs ? Object.keys(pack.prefabs).length : 0,
        appliedAtmosphere: applyAtmosphere && Boolean(pack.atmospherePreset),
      });
    }
    if (action === 'export') {
      const g = args.genre;
      const genre: PixerAssetPackGenre = g === 'horror' || g === 'visual_novel' || g === 'dungeon' || g === 'scifi' || g === 'universal' ? g : 'universal';
      const pack = exportProjectAsAssetPack(this.session.getProject(), {
        id: typeof args.id === 'string' ? args.id : undefined,
        name: typeof args.name === 'string' ? args.name : undefined,
        genre,
      });
      return makeToolSuccess({ ok: true, pack });
    }
    return makeToolError(`Invalid manage_asset_pack action "${action}"`);
  }

  private handleIngestImage(args: Record<string, unknown>): McpToolResult {
    const built = buildImageIngestCommands(this.session.getProject(), args);
    if (!built.ok) return makeToolError(built.error, built.quality ? { quality: built.quality } : undefined);
    const res = this.session.dispatchBatch(built.commands, built.summary);
    if (!res.ok) return makeToolError(res.summary, res);
    this.notifyMutated();
    const payload = {
      ok: true, mode: built.mode, revision: res.revision, summary: built.summary,
      createdSpriteIds: built.createdSpriteIds,
      ...(built.animationIds.length > 0 ? { animationIds: built.animationIds } : {}),
      ...(built.prefabId ? { prefabId: built.prefabId } : {}),
      ...(built.createdPrefabIds && built.createdPrefabIds.length > 0 ? { createdPrefabIds: built.createdPrefabIds } : {}),
      ...(built.tileId !== undefined ? { tileId: built.tileId } : {}),
      ...(built.tileIds && built.tileIds.length > 0 ? { tileIds: built.tileIds } : {}),
      ...(built.createdTileIds && built.createdTileIds.length > 0 ? { createdTileIds: built.createdTileIds } : {}),
      ...(built.cells ? { cells: built.cells } : {}),
      ...(built.contactSheetBytes !== undefined ? { contactSheetBytes: built.contactSheetBytes } : {}),
      ...(built.quality ? { quality: built.quality } : {}),
      ...(built.upgradedSlotId ? { upgradedSlotId: built.upgradedSlotId } : {}),
      warnings: built.warnings,
    };
    const extraBlocks: McpContentBlock[] | undefined = built.contactSheetPngBase64
      ? [{ type: 'image', data: built.contactSheetPngBase64, mimeType: 'image/png' }]
      : undefined;
    return makeToolSuccess(payload, extraBlocks);
  }

  private handleIngestGlb(args: Record<string, unknown>): McpToolResult {
    const built = buildGlbIngestCommands(this.session.getProject(), args);
    if (!built.ok) return makeToolError(built.error);
    const res = this.session.dispatchBatch(built.commands, built.summary);
    if (!res.ok) return makeToolError(res.summary, res);
    this.notifyMutated();
    return makeToolSuccess({
      ok: true, revision: res.revision, summary: built.summary, modelId: built.modelId,
      ...(built.extractedSpriteId ? { extractedSpriteId: built.extractedSpriteId } : {}),
      ...(built.spawnedEntityId ? { spawnedEntityId: built.spawnedEntityId } : {}),
      stats: built.stats, warnings: built.warnings,
    });
  }

  private handleCritiqueCutscene(args: Record<string, unknown>): McpToolResult {
    const cutsceneId = typeof args.cutsceneId === 'string' ? args.cutsceneId.trim() : '';
    if (!cutsceneId) return makeToolError('Expected non-empty "cutsceneId" string');
    const report = critiqueCutsceneAesthetics(this.session.getProject(), cutsceneId);
    return report.ok ? makeToolSuccess(report) : makeToolError(report.suggestions[0] ?? 'Cutscene critique failed', report);
  }

  private handleRunPlaytest(args: Record<string, unknown>): McpToolResult {
    const rawPlan = args.plan;
    if (!isRecord(rawPlan) || !Array.isArray(rawPlan.keypoints) || !Array.isArray(rawPlan.assertions)) {
      return makeToolError('Expected "plan" object with "maxFrames", "keypoints", and "assertions" arrays');
    }
    const plan: EcsKeypointPlaytestPlan = {
      maxFrames: typeof rawPlan.maxFrames === 'number' ? rawPlan.maxFrames : 180,
      keypoints: rawPlan.keypoints as EcsKeypointPlaytestPlan['keypoints'],
      assertions: rawPlan.assertions as EcsKeypointPlaytestPlan['assertions'],
      ...(Array.isArray(rawPlan.watchActorIds) ? { watchActorIds: rawPlan.watchActorIds.filter((s): s is string => typeof s === 'string') } : {}),
      ...(typeof rawPlan.sampleEveryFrames === 'number' ? { sampleEveryFrames: rawPlan.sampleEveryFrames } : {}),
    };
    return makeToolSuccess(runScriptedPlaytest(this.session.getProject(), plan));
  }

  public invokeTool(name: string, args: Record<string, unknown> = {}): McpToolResult {
    switch (name) {
      // === 16 Canonical 2026 MCP 2.0 Tools ===
      case 'inspect_scene': return this.handleInspectScene(args);
      case 'get_editor_grammar':
      case 'describe_editor_grammar': return makeToolSuccess(this.buildGrammarPayload());
      case 'capture_viewport': return this.handleCaptureViewport(args);
      case 'edit_ecs': return this.handleEditEcs(typeof args.action === 'string' ? args.action : '', args);
      case 'control_workbench': return this.handleControlWorkbench(args);
      case 'manage_project': return this.handleManageProject(args);
      case 'manage_audio_manifest': return this.handleAudioAction(typeof args.action === 'string' ? args.action : '', args);
      case 'verify_world_reachability': {
        const proj = this.session.getProject();
        const hasVoxels = Boolean(proj.worldMap?.rooms.some((r) => (r.voxels?.length ?? 0) > 0));
        const mode = typeof args.mode === 'string' ? args.mode : hasVoxels ? '3d' : '2d';
        if (mode === '2d') return makeToolSuccess({ mode, ...analyzeWorldMapReachability(proj) });
        if (mode === '3d') return makeToolSuccess({ mode, ...analyzeWorldMap3DReachability(proj) });
        if (mode === 'action') {
          const opts: ReachabilityOptions = {};
          if (typeof args.heroEntityId === 'string') opts.heroEntityId = args.heroEntityId;
          if (Array.isArray(args.goalEntityIds)) opts.goalEntityIds = args.goalEntityIds.filter((g): g is string => typeof g === 'string');
          return makeToolSuccess({ mode, ...analyzeActionReachability(proj, opts) });
        }
        return makeToolError(`Invalid verify_world_reachability mode "${mode}"`);
      }
      case 'critique_cutscene':
      case 'critique_cutscene_aesthetics': return this.handleCritiqueCutscene(args);
      case 'run_playtest':
      case 'run_scripted_playtest': return this.handleRunPlaytest(args);
      case 'audit_assets': return this.handleAuditAssets(args);
      case 'ingest_image':
      case 'ingest_external_image': return this.handleIngestImage(args);
      case 'ingest_glb':
      case 'ingest_external_glb': return this.handleIngestGlb(args);
      case 'import_map':
      case 'import_external_map': return this.handleImportMap(args);
      case 'manage_asset_pack': return this.handleAssetPackAction(typeof args.action === 'string' ? args.action : '', args);
      case 'get_edit_history':
        return makeToolSuccess({ revision: this.session.getRevision(), canUndo: this.session.canUndo(), canRedo: this.session.canRedo(), history: this.session.getHistory() });

      // === Hidden Backward-Compatible Legacy Aliases ===
      case 'get_scene_semantics': return makeToolSuccess(observeSceneSemantics(this.session.getProject()));
      case 'list_prefabs': return makeToolSuccess({ revision: this.session.getRevision(), prefabs: this.session.listPrefabs() });
      case 'list_custom_sprites': return makeToolSuccess({ revision: this.session.getRevision(), customSprites: this.session.listCustomSprites() });
      case 'query_entities_in_box': {
        const entities = queryEntitiesInBox(this.session.getProject(), extractBoxFilter(args));
        return makeToolSuccess({ count: entities.length, entities });
      }
      case 'get_room_ascii': return makeToolSuccess(renderRoomAscii(this.session.getProject(), typeof args.roomId === 'string' ? args.roomId : undefined));
      case 'analyze_world_map': return makeToolSuccess(analyzeWorldMapReachability(this.session.getProject()));
      case 'get_room_slice_ascii': return makeToolSuccess(renderRoomSliceAscii(this.session.getProject(), typeof args.roomId === 'string' ? args.roomId : undefined, clampZLevel(args.zLevel)));
      case 'analyze_world_map_3d': return makeToolSuccess(analyzeWorldMap3DReachability(this.session.getProject()));
      case 'list_models_3d': return makeToolSuccess({ revision: this.session.getRevision(), models3d: this.session.listModels3D() });
      case 'list_attachable_components': return makeToolSuccess({ components: [...ECS_ATTACHABLE_COMPONENTS] });
      case 'dispatch_ecs_command': return this.handleEditEcs('command', args);
      case 'dispatch_ecs_batch': return this.handleEditEcs('batch', args);
      case 'analyze_reachability': {
        const opts: ReachabilityOptions = {};
        if (typeof args.heroEntityId === 'string') opts.heroEntityId = args.heroEntityId;
        if (Array.isArray(args.goalEntityIds)) opts.goalEntityIds = args.goalEntityIds.filter((g): g is string => typeof g === 'string');
        return makeToolSuccess(analyzeActionReachability(this.session.getProject(), opts));
      }
      case 'undo': return this.handleEditEcs('undo', args);
      case 'redo': return this.handleEditEcs('redo', args);
      case 'install_asset_pack': return this.handleAssetPackAction('install', args);
      case 'export_asset_pack': return this.handleAssetPackAction('export', args);
      case 'export_project_json': return makeToolSuccess({ revision: this.session.getRevision(), project: this.session.getProject() });
      case 'set_audio_manifest': return this.handleAudioAction('set', args);
      case 'upsert_audio_cue': return this.handleAudioAction('upsert_cue', args);
      case 'remove_audio_cue': return this.handleAudioAction('remove_cue', args);
      case 'get_audio_manifest': return this.handleAudioAction('get', args);
      default: return makeToolError(`Unknown Pixer MCP tool: ${name}`);
    }
  }
}
