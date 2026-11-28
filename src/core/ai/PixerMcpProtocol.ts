import {
  ECS_AUDIO_BGM_KEYS,
  ECS_AUDIO_SFX_KEYS,
  ECS_AUDIO_TACTILE_KEYS,
  type EcsAudioChannel,
  type EcsAudioManifestDef,
} from '../ecs/EcsAudioSchema.ts';
import {
  ECS_ATTACHABLE_COMPONENTS,
  ECS_COMMAND_CATALOG,
  EcsStudioSession,
  type EcsStudioCommand,
} from '../ecs/EcsStudioSession.ts';
import {
  ECS_PROCEDURAL_SPRITE_PATTERNS,
  getEntityPrefabId,
  resolveEntityComponents,
  type EcsComponentBundle,
  type EcsProjectV2,
} from '../ecs/EcsProjectSchema.ts';
import { CASTLE_TILE_REGISTRY } from '../ecs/EcsTilemapTypes.ts';
import { ECS_VOXEL_SHAPES } from '../ecs/EcsVoxelVolume.ts';
import {
  runScriptedPlaytest,
  type EcsKeypointPlaytestPlan,
} from './EcsPlaytestVerifier.ts';
import {
  analyzeActionReachability,
  analyzeWorldMap3DReachability,
  analyzeWorldMapReachability,
  observeSceneSemantics,
  renderRoomAscii,
  renderRoomSliceAscii,
  type ReachabilityOptions,
} from './EcsSpatialOracle.ts';
import { critiqueCutsceneAesthetics } from './EcsCinematicOracle.ts';
import {
  ASSET_FACTORY_MCP_TOOLS,
  buildGlbIngestCommands,
  buildImageIngestCommands,
  type McpToolDescriptor,
} from './PixerMcpAssetFactoryTools.ts';
import {
  buildAssetPackInstallCommands,
  buildBuiltinStarterPack,
  buildInteropStudioCommands,
  detectJsonInteropFormat,
  exportProjectAsAssetPack,
  parseLdtkProject,
  parseTiledMap,
  validateAssetPackManifest,
  type BuiltinStarterPackGenre,
  type DecodedPngImage,
  type PixerAssetPackGenre,
} from '../interop/index.ts';

export const PIXER_MCP_PROTOCOL_VERSION = '2024-11-05';

export interface McpJsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export type { McpToolDescriptor };

export interface EcsEntityBoxQuery {
  roomId?: string;
  minX?: number;
  maxX?: number;
  minY?: number;
  maxY?: number;
  minZ?: number;
  maxZ?: number;
  tag?: string;
  prefabId?: string;
  component?: string;
}

export interface EcsEntityBoxMatch {
  id: string;
  tag: string;
  roomId?: string;
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  yaw: number;
  prefabId?: string;
  components: string[];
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

function roundBoxCoord(v: number): number {
  const r = Math.round(v * 100) / 100;
  return r === 0 ? 0 : r;
}

/**
 * Pure, DOM-free spatial AABB & metadata entity query shared by MCP (`query_entities_in_box`)
 * and `AgentBridge` (`ecs.queryEntitiesInBox`).
 */
export function queryEntitiesInBox(
  project: EcsProjectV2,
  filter: EcsEntityBoxQuery = {},
): EcsEntityBoxMatch[] {
  const minX = typeof filter.minX === 'number' && Number.isFinite(filter.minX) ? filter.minX : undefined;
  const maxX = typeof filter.maxX === 'number' && Number.isFinite(filter.maxX) ? filter.maxX : undefined;
  const minY = typeof filter.minY === 'number' && Number.isFinite(filter.minY) ? filter.minY : undefined;
  const maxY = typeof filter.maxY === 'number' && Number.isFinite(filter.maxY) ? filter.maxY : undefined;
  const minZ = typeof filter.minZ === 'number' && Number.isFinite(filter.minZ) ? filter.minZ : undefined;
  const maxZ = typeof filter.maxZ === 'number' && Number.isFinite(filter.maxZ) ? filter.maxZ : undefined;
  const roomFilter = typeof filter.roomId === 'string' && filter.roomId.length > 0 ? filter.roomId : undefined;
  const tagFilter = typeof filter.tag === 'string' && filter.tag.length > 0 ? filter.tag : undefined;
  const prefabFilter = typeof filter.prefabId === 'string' && filter.prefabId.length > 0 ? filter.prefabId : undefined;
  const compFilter = typeof filter.component === 'string' && filter.component.length > 0 ? filter.component : undefined;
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

    const x = c.transform.x;
    const y = c.transform.y;
    const w = c.transform.w ?? 16;
    const h = c.transform.h ?? 16;
    const z = c.spatial3d?.z ?? 0;
    const yaw = c.spatial3d?.yaw ?? 0;

    if (minX !== undefined) {
      const pointQueryX = maxX !== undefined && maxX === minX;
      if (w > 0 && !pointQueryX ? x + w <= minX : x + w < minX) continue;
    }
    if (maxX !== undefined && x > maxX) continue;

    if (minY !== undefined) {
      const pointQueryY = maxY !== undefined && maxY === minY;
      if (h > 0 && !pointQueryY ? y + h <= minY : y + h < minY) continue;
    }
    if (maxY !== undefined && y > maxY) continue;

    if (minZ !== undefined && z < minZ) continue;
    if (maxZ !== undefined && z > maxZ) continue;

    const components = listEntityBoxComponents(c);
    if (compFilter !== undefined) {
      const hasComp =
        components.includes(compFilter) || (compFilter === 'animatorId' && Boolean(c.animatorId));
      if (!hasComp) continue;
    }

    out.push({
      id: ent.id,
      tag,
      ...(entRoomId ? { roomId: entRoomId } : {}),
      x: roundBoxCoord(x),
      y: roundBoxCoord(y),
      z: roundBoxCoord(z),
      w: roundBoxCoord(w),
      h: roundBoxCoord(h),
      yaw: roundBoxCoord(yaw),
      ...(pid ? { prefabId: pid } : {}),
      components,
    });
  }
  return out;
}

export const PIXER_MCP_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: 'get_scene_semantics',
    description:
      'Returns a compact, token-efficient multi-dimensional spatial topology summary (entities with z/height/dimensionMask, projection mode, solid platforms, grapple anchors, trigger zones, prefabs, and structural warnings).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_prefabs',
    description: 'Lists all reusable Prefabs in the current ECS project with category, component keys, and live linked instance counts.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_custom_sprites',
    description: 'Lists all project-embedded custom pixel sprites (palette grids & Oklab+Bayer procedural recipes) hot-compiled into TextureAtlas.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'describe_editor_grammar',
    description:
      'Self-describing schema for AI agents: returns all valid EcsStudioCommand grammars (including duplicate_entities, transform_entities, align_entities, set_room_voxel, fill_room_box_3d, set_camera_3d_pose, upsert_custom_sprite, upsert_animation, set_atmosphere, stamp_room_ascii, upsert_interaction_rule, upsert_ai_profile, upsert_tile_def), attachable components, procedural sprite patterns, voxel shapes, custom sprites, 3D models, and active built-in + custom tile IDs.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'query_entities_in_box',
    description:
      'Queries entities matching optional 3D AABB bounds (minX/maxX/minY/maxY/minZ/maxZ), roomId, tag, prefabId, or attached component key, returning compact spatial coordinates, yaw, and components.',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string', description: 'Optional room ID filter.' },
        minX: { type: 'number', description: 'Optional minimum world X bound.' },
        maxX: { type: 'number', description: 'Optional maximum world X bound.' },
        minY: { type: 'number', description: 'Optional minimum world Y bound.' },
        maxY: { type: 'number', description: 'Optional maximum world Y bound.' },
        minZ: { type: 'number', description: 'Optional minimum world Z elevation bound.' },
        maxZ: { type: 'number', description: 'Optional maximum world Z elevation bound.' },
        tag: { type: 'string', description: 'Optional entity tag filter.' },
        prefabId: { type: 'string', description: 'Optional linked Prefab ID filter.' },
        component: { type: 'string', description: 'Optional attached component key filter (e.g. light, spatial3d, mesh3d, health).' },
      },
    },
  },
  {
    name: 'get_room_ascii',
    description:
      'Renders a compact 2D ASCII blueprint (~150 tokens) of a WorldMap room showing walls, floors, hazards, locked gates, portals, and entity coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string', description: 'Optional room ID (defaults to worldMap.startRoomId).' },
      },
    },
  },
  {
    name: 'analyze_world_map',
    description:
      'Runs a deterministic multi-room BFS + key/switch dependency solver to prove all rooms, portals, interactions, and Bosses are reachable with zero soft-locks.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_room_slice_ascii',
    description:
      'Renders a single story zLevel (0..7) 3D voxel slice of a WorldMap room as compact ASCII (# cube, = half_slab, ^/v/</> ramps & stairs, A arch, @ hero, M entities).',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string', description: 'Optional room ID (defaults to worldMap.startRoomId).' },
        zLevel: { type: 'number', minimum: 0, maximum: 7, description: 'Story Z level 0..7 (default 0).' },
      },
    },
  },
  {
    name: 'analyze_world_map_3d',
    description:
      'Runs a multi-story 3D BFS over (col, row, zLevel) across stairs, ramps, arches, upper decks, and portals to verify 3D reachability with zero soft-locks.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_models_3d',
    description: 'Lists all 3D cuboid / glTF rawMesh model assets registered in project.models3d.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_attachable_components',
    description: 'Lists all dynamic ECS component keys supported by attach_component and detach_component (including spatial3d, characterMotor2d, grappleAnchor, triggerZone, verletChain).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'dispatch_ecs_command',
    description:
      'Executes a single transactional EcsStudioCommand (spawn_entity, patch_entity, attach_component, set_atmosphere, upsert_animation, set_projection, upsert_script with EventGraph layout, create_prefab, instantiate_prefab, update_prefab, etc.) with automatic schema validation and rollback on error.',
    inputSchema: {
      type: 'object',
      required: ['command'],
      properties: {
        command: { type: 'object', description: 'Valid EcsStudioCommand object with a "type" discriminator.' },
      },
    },
  },
  {
    name: 'dispatch_ecs_batch',
    description:
      'Executes an array of EcsStudioCommand objects atomically as a single Undo/Redo transaction. Rolls back completely if any step fails.',
    inputSchema: {
      type: 'object',
      required: ['commands'],
      properties: {
        commands: { type: 'array', items: { type: 'object' }, minItems: 1 },
        label: { type: 'string', description: 'Optional human-readable history summary for this atomic batch.' },
      },
    },
  },
  {
    name: 'analyze_reachability',
    description:
      'Runs the kinematic spatial reachability & soft-lock oracle over CharacterMotor2D platforms, jump/dash envelopes, grapple anchors, and trigger/goal zones.',
    inputSchema: {
      type: 'object',
      properties: {
        heroEntityId: { type: 'string' },
        goalEntityIds: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'run_scripted_playtest',
    description:
      'Executes a deterministic 60Hz headless playtest with timed input keypoints and structured assertions (reach_entity, reach_rect, global_gte, score_gte, event_fired, no_nan_positions).',
    inputSchema: {
      type: 'object',
      required: ['plan'],
      properties: {
        plan: {
          type: 'object',
          required: ['maxFrames', 'keypoints', 'assertions'],
          properties: {
            maxFrames: { type: 'number', minimum: 1, maximum: 3600 },
            keypoints: { type: 'array', items: { type: 'object' } },
            assertions: { type: 'array', items: { type: 'object' } },
            watchActorIds: { type: 'array', items: { type: 'string' } },
            sampleEveryFrames: { type: 'number' },
          },
        },
      },
    },
  },
  {
    name: 'undo',
    description: 'Reverts the most recent committed ECS edit or atomic batch.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'redo',
    description: 'Re-applies the most recently undone ECS edit or atomic batch.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'import_external_map',
    description:
      'Imports an industry-standard LDtk (.ldtk) or Tiled (.tmj/.json, CSV or Base64 zlib/gzip) map atomically via EcsStudioSession.dispatchBatch (single Undo step) and automatically runs BFS reachability analysis.',
    inputSchema: {
      type: 'object',
      required: ['jsonText'],
      properties: {
        format: {
          type: 'string',
          enum: ['auto', 'ldtk', 'tiled'],
          description: 'Optional format hint (defaults to auto-detection).',
        },
        jsonText: { type: 'string', description: 'Raw LDtk or Tiled JSON string.' },
        sourceName: { type: 'string', description: 'Optional source file name for ID prefixing.' },
        replaceWorldMap: { type: 'boolean', description: 'Replace current WorldMap rooms & entities (default true).' },
        wallExtrudeH: { type: 'number', minimum: 8, maximum: 48, description: 'HD-2D wall extrusion height in px (default 24).' },
      },
    },
  },
  {
    name: 'critique_cutscene_aesthetics',
    description:
      'Runs the FilmFlow-inspired 60Hz headless scout & 5-axis mathematical cinematography critic oracle on a cutsceneId (evaluating wall occlusion, Rule-of-Thirds/Toric framing, 180-deg axis continuity, Murch dramaturgy, and 3-phase spring handback) and returns an ASCII storyboard.',
    inputSchema: {
      type: 'object',
      required: ['cutsceneId'],
      properties: {
        cutsceneId: { type: 'string', description: 'ID of the cutscene in project.cutscenes to evaluate.' },
      },
    },
  },
  {
    name: 'install_asset_pack',
    description:
      'Installs a cross-genre PixerAssetPackManifest (either a built-in starter pack for horror / visual_novel / dungeon or a custom pack JSON) atomically into the active project via a single Undo step.',
    inputSchema: {
      type: 'object',
      properties: {
        builtinGenre: {
          type: 'string',
          enum: ['horror', 'visual_novel', 'dungeon'],
          description: 'Optional built-in cross-genre starter pack to install.',
        },
        packJson: {
          description: 'Optional custom PixerAssetPackManifest JSON string or object.',
        },
        applyAtmosphere: {
          type: 'boolean',
          description: 'Whether to apply the pack atmosphere preset (default false).',
        },
      },
    },
  },
  {
    name: 'export_asset_pack',
    description:
      'Exports the active project custom sprites, tileDefs, prefabs, animations, and atmosphere into a portable PixerAssetPackManifest v1 JSON.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional pack slug ID.' },
        name: { type: 'string', description: 'Optional human-readable pack name.' },
        genre: {
          type: 'string',
          enum: ['horror', 'visual_novel', 'dungeon', 'scifi', 'universal'],
          description: 'Target pack genre tag.',
        },
      },
    },
  },
  {
    name: 'export_project_json',
    description: 'Exports the full validated EcsProjectV2 JSON document and current revision number.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  ...ASSET_FACTORY_MCP_TOOLS,
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function makeToolSuccess(payload: unknown): {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: unknown;
  isError: boolean;
} {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: false,
  };
}

function makeToolError(message: string, details?: unknown): {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: unknown;
  isError: boolean;
} {
  const payload = { ok: false, error: message, ...(details !== undefined ? { details } : {}) };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: true,
  };
}

/**
 * Pure, DOM-free, zero-dependency Model Context Protocol (MCP) JSON-RPC 2.0 router
 * backed directly by `EcsStudioSession`, `EcsSpatialOracle`, and `EcsPlaytestVerifier`.
 * Directly unit-testable in Node and mountable over stdio in `scripts/pixer-mcp.ts`.
 */
export class PixerMcpSession {
  public readonly session: EcsStudioSession;

  constructor(initialProject: EcsProjectV2) {
    this.session = new EcsStudioSession(initialProject);
  }

  public handleRequest(raw: unknown): McpJsonRpcResponse | null {
    if (!isRecord(raw) || raw.jsonrpc !== '2.0' || typeof raw.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      };
    }

    const req = raw as unknown as McpJsonRpcRequest;
    const hasId = req.id !== undefined;
    const id = req.id ?? null;

    // Notifications (no id) do not return a JSON-RPC response
    if (!hasId && req.method.startsWith('notifications/')) {
      return null;
    }

    switch (req.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PIXER_MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'pixer-ecs-mcp', version: '9.5.0' },
          },
        };

      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };

      case 'tools/list':
        return {
          jsonrpc: '2.0',
          id,
          result: { tools: PIXER_MCP_TOOLS },
        };

      case 'tools/call': {
        const params = isRecord(req.params) ? req.params : {};
        const name = typeof params.name === 'string' ? params.name : '';
        const args = isRecord(params.arguments) ? params.arguments : {};
        if (!name) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Missing required tool name' },
          };
        }
        return {
          jsonrpc: '2.0',
          id,
          result: this.invokeTool(name, args),
        };
      }

      default:
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        };
    }
  }

  public invokeTool(
    name: string,
    args: Record<string, unknown> = {},
  ): {
    content: Array<{ type: 'text'; text: string }>;
    structuredContent: unknown;
    isError: boolean;
  } {
    switch (name) {
      case 'get_scene_semantics':
        return makeToolSuccess(observeSceneSemantics(this.session.getProject()));

      case 'list_prefabs':
        return makeToolSuccess({
          revision: this.session.getRevision(),
          prefabs: this.session.listPrefabs(),
        });

      case 'list_custom_sprites':
        return makeToolSuccess({
          revision: this.session.getRevision(),
          customSprites: this.session.listCustomSprites(),
        });

      case 'describe_editor_grammar': {
        const proj = this.session.getProject();
        const mergedTiles = new Map(CASTLE_TILE_REGISTRY.map((t) => [t.id, t]));
        if (proj.worldMap?.tileDefs) {
          for (const td of proj.worldMap.tileDefs) mergedTiles.set(td.id, td);
        }
        return makeToolSuccess({
          commands: ECS_COMMAND_CATALOG,
          attachableComponents: [...ECS_ATTACHABLE_COMPONENTS],
          proceduralSpritePatterns: [...ECS_PROCEDURAL_SPRITE_PATTERNS],
          voxelShapes: [...ECS_VOXEL_SHAPES],
          customSprites: this.session.listCustomSprites(),
          models3d: this.session.listModels3D(),
          tiles: Array.from(mergedTiles.values()).map((t) => ({
            id: t.id,
            name: t.name,
            layer: t.layer,
            sprite: t.sprite,
            ...(t.sideSprite ? { sideSprite: t.sideSprite } : {}),
            solid: t.solid,
            ...(t.hazard ? { hazard: true } : {}),
            ...(t.extrudeH ? { extrudeH: t.extrudeH } : {}),
            ...(t.renderH ? { renderH: t.renderH } : {}),
            ...(t.wallMaterial ? { wallMaterial: t.wallMaterial } : {}),
            ...(t.roughness !== undefined ? { roughness: t.roughness } : {}),
            ...(t.metallic !== undefined ? { metallic: t.metallic } : {}),
            ...(t.emissive !== undefined ? { emissive: t.emissive } : {}),
            ...(t.unlockGlobal ? { unlockGlobal: t.unlockGlobal } : {}),
          })),
        });
      }

      case 'query_entities_in_box': {
        const filter: EcsEntityBoxQuery = {
          ...(typeof args.roomId === 'string' ? { roomId: args.roomId } : {}),
          ...(typeof args.minX === 'number' ? { minX: args.minX } : {}),
          ...(typeof args.maxX === 'number' ? { maxX: args.maxX } : {}),
          ...(typeof args.minY === 'number' ? { minY: args.minY } : {}),
          ...(typeof args.maxY === 'number' ? { maxY: args.maxY } : {}),
          ...(typeof args.minZ === 'number' ? { minZ: args.minZ } : {}),
          ...(typeof args.maxZ === 'number' ? { maxZ: args.maxZ } : {}),
          ...(typeof args.tag === 'string' ? { tag: args.tag } : {}),
          ...(typeof args.prefabId === 'string' ? { prefabId: args.prefabId } : {}),
          ...(typeof args.component === 'string' ? { component: args.component } : {}),
        };
        const entities = queryEntitiesInBox(this.session.getProject(), filter);
        return makeToolSuccess({ count: entities.length, entities });
      }

      case 'get_room_ascii': {
        const roomId = typeof args.roomId === 'string' ? args.roomId : undefined;
        return makeToolSuccess(renderRoomAscii(this.session.getProject(), roomId));
      }

      case 'analyze_world_map':
        return makeToolSuccess(analyzeWorldMapReachability(this.session.getProject()));

      case 'get_room_slice_ascii': {
        const roomId = typeof args.roomId === 'string' ? args.roomId : undefined;
        const zLevel =
          typeof args.zLevel === 'number' && Number.isFinite(args.zLevel)
            ? Math.max(0, Math.min(7, Math.floor(args.zLevel)))
            : 0;
        return makeToolSuccess(renderRoomSliceAscii(this.session.getProject(), roomId, zLevel));
      }

      case 'analyze_world_map_3d':
        return makeToolSuccess(analyzeWorldMap3DReachability(this.session.getProject()));

      case 'list_models_3d':
        return makeToolSuccess({
          revision: this.session.getRevision(),
          models3d: this.session.listModels3D(),
        });

      case 'list_attachable_components':
        return makeToolSuccess({ components: [...ECS_ATTACHABLE_COMPONENTS] });

      case 'dispatch_ecs_command': {
        const cmd = args.command;
        if (!isRecord(cmd) || typeof cmd.type !== 'string') {
          return makeToolError('Expected "command" object with string "type"');
        }
        const res = this.session.dispatch(cmd as unknown as EcsStudioCommand);
        return res.ok ? makeToolSuccess(res) : makeToolError(res.summary, res);
      }

      case 'dispatch_ecs_batch': {
        const cmds = args.commands;
        if (!Array.isArray(cmds) || cmds.length === 0 || !cmds.every((c) => isRecord(c) && typeof c.type === 'string')) {
          return makeToolError('Expected non-empty "commands" array of valid EcsStudioCommand objects');
        }
        const label = typeof args.label === 'string' ? args.label : undefined;
        const res = this.session.dispatchBatch(cmds as unknown as EcsStudioCommand[], label);
        return res.ok ? makeToolSuccess(res) : makeToolError(res.summary, res);
      }

      case 'analyze_reachability': {
        const opts: ReachabilityOptions = {};
        if (typeof args.heroEntityId === 'string') opts.heroEntityId = args.heroEntityId;
        if (Array.isArray(args.goalEntityIds)) {
          opts.goalEntityIds = args.goalEntityIds.filter((g): g is string => typeof g === 'string');
        }
        return makeToolSuccess(analyzeActionReachability(this.session.getProject(), opts));
      }

      case 'run_scripted_playtest': {
        const rawPlan = args.plan;
        if (!isRecord(rawPlan) || !Array.isArray(rawPlan.keypoints) || !Array.isArray(rawPlan.assertions)) {
          return makeToolError('Expected "plan" object with "maxFrames", "keypoints", and "assertions" arrays');
        }
        const plan: EcsKeypointPlaytestPlan = {
          maxFrames: typeof rawPlan.maxFrames === 'number' ? rawPlan.maxFrames : 180,
          keypoints: rawPlan.keypoints as EcsKeypointPlaytestPlan['keypoints'],
          assertions: rawPlan.assertions as EcsKeypointPlaytestPlan['assertions'],
          ...(Array.isArray(rawPlan.watchActorIds)
            ? { watchActorIds: rawPlan.watchActorIds.filter((s): s is string => typeof s === 'string') }
            : {}),
          ...(typeof rawPlan.sampleEveryFrames === 'number' ? { sampleEveryFrames: rawPlan.sampleEveryFrames } : {}),
        };
        const report = runScriptedPlaytest(this.session.getProject(), plan);
        return makeToolSuccess(report);
      }

      case 'undo': {
        const res = this.session.undo();
        return res.ok ? makeToolSuccess(res) : makeToolError(res.summary, res);
      }

      case 'redo': {
        const res = this.session.redo();
        return res.ok ? makeToolSuccess(res) : makeToolError(res.summary, res);
      }

      case 'import_external_map': {
        const jsonText = typeof args.jsonText === 'string' ? args.jsonText : '';
        if (!jsonText.trim()) {
          return makeToolError('Expected non-empty "jsonText" string containing LDtk or Tiled JSON');
        }
        const rawFmt = typeof args.format === 'string' ? args.format : 'auto';
        const detected = rawFmt === 'auto' ? detectJsonInteropFormat(jsonText) : rawFmt;
        if (detected !== 'ldtk' && detected !== 'tiled') {
          return makeToolError(`Unsupported or unrecognized external map format: ${String(detected)}`);
        }
        const sourceName =
          typeof args.sourceName === 'string' && args.sourceName.trim()
            ? args.sourceName.trim()
            : detected === 'ldtk'
              ? 'mcp_import.ldtk'
              : 'mcp_import.tmj';
        const wallExtrudeH =
          typeof args.wallExtrudeH === 'number' && Number.isFinite(args.wallExtrudeH)
            ? args.wallExtrudeH
            : 24;
        const replaceWorldMap = args.replaceWorldMap !== false;

        try {
          const emptyAssets = new Map<string, DecodedPngImage>();
          const parsed =
            detected === 'ldtk'
              ? parseLdtkProject(jsonText, emptyAssets, sourceName, { wallExtrudeH })
              : parseTiledMap(jsonText, emptyAssets, sourceName, { wallExtrudeH });
          const cmds = buildInteropStudioCommands(parsed, this.session.getProject(), {
            replaceWorldMap,
            wallExtrudeH,
          });
          const res = this.session.dispatchBatch(cmds, `外部匯入 ${parsed.sourceName} (${parsed.format})`);
          if (!res.ok) {
            return makeToolError(res.summary, res);
          }
          const reachability = analyzeWorldMapReachability(this.session.getProject());
          return makeToolSuccess({
            ok: true,
            revision: res.revision,
            format: parsed.format,
            summary: parsed.summary,
            rooms: parsed.rooms.length,
            tileDefs: parsed.tileDefs.length,
            portals: parsed.portals.length,
            entities: parsed.entities.length,
            customSprites: parsed.customSprites.length,
            warnings: parsed.warnings,
            missingAssetPaths: parsed.missingAssetPaths,
            reachability,
          });
        } catch (err) {
          return makeToolError(err instanceof Error ? err.message : String(err));
        }
      }

      case 'critique_cutscene_aesthetics': {
        const cutsceneId = typeof args.cutsceneId === 'string' ? args.cutsceneId.trim() : '';
        if (!cutsceneId) {
          return makeToolError('Expected non-empty "cutsceneId" string');
        }
        const report = critiqueCutsceneAesthetics(this.session.getProject(), cutsceneId);
        return report.ok ? makeToolSuccess(report) : makeToolError(report.suggestions[0] ?? 'Cutscene critique failed', report);
      }

      case 'install_asset_pack': {
        const builtinGenre =
          args.builtinGenre === 'horror' ||
          args.builtinGenre === 'visual_novel' ||
          args.builtinGenre === 'dungeon'
            ? (args.builtinGenre as BuiltinStarterPackGenre)
            : null;
        let pack;
        if (builtinGenre) {
          pack = buildBuiltinStarterPack(builtinGenre);
        } else if (args.packJson !== undefined) {
          let parsedRaw: unknown = args.packJson;
          if (typeof args.packJson === 'string') {
            try {
              parsedRaw = JSON.parse(args.packJson);
            } catch (err) {
              return makeToolError(`Invalid packJson string: ${err instanceof Error ? err.message : String(err)}`);
            }
          }
          const valid = validateAssetPackManifest(parsedRaw);
          if (!valid.ok) {
            return makeToolError(`Asset pack validation failed: ${valid.errors[0] ?? 'invalid'}`, valid.errors);
          }
          pack = valid.pack;
        } else {
          return makeToolError('Expected either "builtinGenre" or "packJson"');
        }

        const applyAtmosphere = args.applyAtmosphere === true;
        const cmds = buildAssetPackInstallCommands(pack, this.session.getProject(), { applyAtmosphere });
        const res = this.session.dispatchBatch(cmds, `安裝資產包：${pack.name}`);
        if (!res.ok) {
          return makeToolError(res.summary, res);
        }
        return makeToolSuccess({
          ok: true,
          revision: res.revision,
          packId: pack.id,
          name: pack.name,
          genre: pack.genre,
          sprites: pack.sprites.length,
          tileDefs: pack.tileDefs?.length ?? 0,
          prefabs: pack.prefabs ? Object.keys(pack.prefabs).length : 0,
          appliedAtmosphere: applyAtmosphere && Boolean(pack.atmospherePreset),
        });
      }

      case 'export_asset_pack': {
        const genre =
          args.genre === 'horror' ||
          args.genre === 'visual_novel' ||
          args.genre === 'dungeon' ||
          args.genre === 'scifi' ||
          args.genre === 'universal'
            ? (args.genre as PixerAssetPackGenre)
            : 'universal';
        const pack = exportProjectAsAssetPack(this.session.getProject(), {
          id: typeof args.id === 'string' ? args.id : undefined,
          name: typeof args.name === 'string' ? args.name : undefined,
          genre,
        });
        return makeToolSuccess({ ok: true, pack });
      }

      case 'export_project_json':
        return makeToolSuccess({
          revision: this.session.getRevision(),
          project: this.session.getProject(),
        });

      case 'ingest_external_image': {
        const built = buildImageIngestCommands(this.session.getProject(), args);
        if (!built.ok) return makeToolError(built.error);
        const res = this.session.dispatchBatch(built.commands, built.summary);
        if (!res.ok) return makeToolError(res.summary, res);
        return makeToolSuccess({
          ok: true,
          revision: res.revision,
          summary: built.summary,
          createdSpriteIds: built.createdSpriteIds,
          ...(built.animationIds.length > 0 ? { animationIds: built.animationIds } : {}),
          ...(built.prefabId ? { prefabId: built.prefabId } : {}),
          ...(built.tileId !== undefined ? { tileId: built.tileId } : {}),
          ...(built.tileIds && built.tileIds.length > 0 ? { tileIds: built.tileIds } : {}),
          warnings: built.warnings,
        });
      }

      case 'ingest_external_glb': {
        const built = buildGlbIngestCommands(this.session.getProject(), args);
        if (!built.ok) return makeToolError(built.error);
        const res = this.session.dispatchBatch(built.commands, built.summary);
        if (!res.ok) return makeToolError(res.summary, res);
        return makeToolSuccess({
          ok: true,
          revision: res.revision,
          summary: built.summary,
          modelId: built.modelId,
          ...(built.extractedSpriteId ? { extractedSpriteId: built.extractedSpriteId } : {}),
          ...(built.spawnedEntityId ? { spawnedEntityId: built.spawnedEntityId } : {}),
          stats: built.stats,
          warnings: built.warnings,
        });
      }

      case 'set_audio_manifest': {
        if (!isRecord(args.manifest)) {
          return makeToolError('Expected "manifest" object');
        }
        const res = this.session.dispatch({
          type: 'set_audio_manifest',
          manifest: args.manifest as unknown as EcsAudioManifestDef,
          merge: args.merge === true,
        });
        return res.ok
          ? makeToolSuccess({ ...res, manifest: this.session.getAudioManifest() ?? {} })
          : makeToolError(res.summary, res);
      }

      case 'upsert_audio_cue': {
        const res = this.session.dispatch({
          type: 'upsert_audio_cue',
          channel: args.channel as EcsAudioChannel,
          key: typeof args.key === 'string' ? args.key : '',
          url: typeof args.url === 'string' ? args.url : '',
        });
        return res.ok
          ? makeToolSuccess({ ...res, manifest: this.session.getAudioManifest() ?? {} })
          : makeToolError(res.summary, res);
      }

      case 'remove_audio_cue': {
        const res = this.session.dispatch({
          type: 'remove_audio_cue',
          channel: args.channel as EcsAudioChannel,
          key: typeof args.key === 'string' ? args.key : '',
        });
        return res.ok
          ? makeToolSuccess({ ...res, manifest: this.session.getAudioManifest() ?? {} })
          : makeToolError(res.summary, res);
      }

      case 'get_audio_manifest':
        return makeToolSuccess({
          revision: this.session.getRevision(),
          manifest: this.session.getAudioManifest() ?? {},
          allowedKeys: {
            sfx: [...ECS_AUDIO_SFX_KEYS],
            bgm: [...ECS_AUDIO_BGM_KEYS],
            tactile: [...ECS_AUDIO_TACTILE_KEYS],
          },
        });

      default:
        return makeToolError(`Unknown Pixer MCP tool: ${name}`);
    }
  }
}
