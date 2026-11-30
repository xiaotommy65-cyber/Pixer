import { ECS_ASSET_ORIGINS, ECS_ASSET_ROLES } from '../ecs/EcsAssetSpec.ts';
import { ECS_AUDIO_BGM_KEYS, ECS_AUDIO_SFX_KEYS, ECS_AUDIO_TACTILE_KEYS } from '../ecs/EcsAudioSchema.ts';
import type { EcsProjectV2 } from '../ecs/EcsProjectSchema.ts';
import { PIXEL_FORGE_PALETTES } from '../interop/PixelForgeProcessor.ts';

export const PIXER_MCP_PROTOCOL_VERSION = '2025-11-25';
export const PIXER_MCP_SUPPORTED_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'] as const;
export type PixerMcpProtocolVersion = (typeof PIXER_MCP_SUPPORTED_VERSIONS)[number];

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
export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}
export type McpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' };
export interface McpToolResult {
  content: McpContentBlock[];
  structuredContent: unknown;
  isError: boolean;
}
export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
}
export interface McpResourceDescriptor { uri: string; name: string; description: string; mimeType: string; }
export interface McpResourceTemplateDescriptor { uriTemplate: string; name: string; description: string; mimeType: string; }
export interface McpPromptArgument { name: string; description: string; required?: boolean; }
export interface McpPromptDescriptor { name: string; description: string; arguments: readonly McpPromptArgument[]; }
export interface McpPromptMessage { role: 'user' | 'assistant'; content: { type: 'text'; text: string }; }
export interface McpPromptGetResult { description: string; messages: McpPromptMessage[]; }

export type McpWorkbenchSliceCutawayMode = 'all' | 'ghost_above' | 'solo_floor';
export type McpWorkbenchGizmoMode = 'move' | 'rotate' | 'scale';
export type McpWorkbenchEditLayer = 'ground' | 'wall' | 'decor' | 'voxel3d';
export type McpWorkbenchToolId = 'select' | 'brush' | 'rect' | 'fill' | 'erase' | 'eyedropper' | 'stamp' | 'pan';
export type McpWorkbenchCameraViewChoice = 'perspective' | 'ortho_top' | 'ortho_front' | 'ortho_side' | 'ortho_iso' | 'quad';

export interface McpWorkbenchState {
  activeRoomId: string;
  selectedEntityIds: string[];
  activeTool: McpWorkbenchToolId;
  gizmoMode: McpWorkbenchGizmoMode;
  editLayer: McpWorkbenchEditLayer;
  activeZLevel: number;
  sliceCutawayMode: McpWorkbenchSliceCutawayMode;
  snapStep: number;
  extrudeStories: number;
  cameraX: number;
  cameraY: number;
  editorZoom: number;
  simRunning: boolean;
  viewMode: McpWorkbenchCameraViewChoice;
  quadView: boolean;
}

/** Structurally compatible with `PixelAtelierWorkbenchAgentApi` without creating a circular import to `AgentBridge.ts`. */
export interface PixerMcpWorkbenchBridge {
  isMounted(): boolean;
  getState(): McpWorkbenchState | null;
  setSelection(entityIds: string[]): string[];
  focusSelection(): boolean;
  focusEntity(entityId: string): boolean;
  setActiveRoom(roomId: string): boolean;
  setActiveZLevel(zLevel: number): number;
  setSliceCutaway(mode: McpWorkbenchSliceCutawayMode): McpWorkbenchSliceCutawayMode;
  setTool(tool: McpWorkbenchToolId): McpWorkbenchToolId;
  setGizmoMode(mode: McpWorkbenchGizmoMode): McpWorkbenchGizmoMode;
  setLayer(layer: McpWorkbenchEditLayer): McpWorkbenchEditLayer;
  setSnapStep(stepPx: number): number;
  setEditorCamera(x: number, y: number, zoom?: number): boolean;
  resetEditorCamera(): boolean;
  setViewMode(view: McpWorkbenchCameraViewChoice): boolean;
  setSimRunning(running: boolean): boolean;
  captureViewportPng(): string | null;
}

export interface PixerMcpBuiltinSummary { id: string; code?: string; title: string; genre?: string; }

export interface PixerMcpHostHooks {
  workbench?: () => PixerMcpWorkbenchBridge | null;
  listBuiltins?: () => PixerMcpBuiltinSummary[];
  loadBuiltin?: (builtinId: string) => EcsProjectV2 | null;
  saveProjectFile?: (filePath: string, project: EcsProjectV2) => { ok: boolean; path?: string; bytes?: number; error?: string };
  loadProjectFile?: (filePath: string) => { ok: boolean; project?: EcsProjectV2; error?: string };
  onProjectMutated?: (project: EcsProjectV2) => void;
}

const STR = { type: 'string' };
const NUM = { type: 'number' };
const BOOL = { type: 'boolean' };
const OBJ = { type: 'object' };
const STR_ARR = { type: 'array', items: STR };
const OBJ_ARR = { type: 'array', items: OBJ };
const VALID_IMAGE_PROFILES = ['sprite', 'wall_pair', 'prop_emissive', 'portrait', 'tileset'] as const;
const VALID_FORGE_PALETTES = PIXEL_FORGE_PALETTES.map((p) => p.id);
const VALID_TILE_LAYERS = ['ground', 'wall', 'decor'] as const;
const VALID_VIEW_MODES: readonly McpWorkbenchCameraViewChoice[] = ['perspective', 'ortho_top', 'ortho_front', 'ortho_side', 'ortho_iso', 'quad'];
const AUDIO_KEYS_HINT = `sfx: ${ECS_AUDIO_SFX_KEYS.join(', ')}; bgm: ${ECS_AUDIO_BGM_KEYS.join(', ')}; tactile: ${ECS_AUDIO_TACTILE_KEYS.join(', ')}.`;

const ro = (title: string): McpToolAnnotations => ({ title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
const rw = (title: string, idempotentHint = false): McpToolAnnotations => ({ title, readOnlyHint: false, destructiveHint: false, idempotentHint, openWorldHint: false });
const okOut = (props: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'object', properties: { ok: BOOL, ...props }, additionalProperties: true });

/** Curated 2026 MCP 2.0 (`2025-11-25`) catalog: exactly 16 orthogonal tools with annotations + input/output schemas. */
export const PIXER_MCP_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: 'inspect_scene',
    description: 'Reads compact views of the active ECS project: spatial semantics, 3D AABB entity query, 2D room ASCII blueprint, 3D voxel slice ASCII, or asset/room catalog summary.',
    annotations: ro('Inspect Scene'),
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['semantics', 'entities_in_box', 'room_ascii', 'room_slice', 'catalog_summary'] },
        roomId: STR,
        zLevel: { type: 'number', minimum: 0, maximum: 7 },
        box: {
          type: 'object',
          properties: { roomId: STR, minX: NUM, maxX: NUM, minY: NUM, maxY: NUM, minZ: NUM, maxZ: NUM, tag: STR, prefabId: STR, component: STR },
        },
      },
    },
    outputSchema: { type: 'object', properties: { mode: STR }, additionalProperties: true },
  },
  {
    name: 'get_editor_grammar',
    description: 'Returns the full 54-command EcsStudioCommand catalog, attachable components, procedural sprite patterns, voxel shapes, custom sprites, 3D models, merged tiles, and audio channels.',
    annotations: ro('Get Editor Grammar'),
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      required: ['commands', 'attachableComponents', 'proceduralSpritePatterns', 'voxelShapes', 'tiles', 'audioChannels'],
      properties: { commands: OBJ_ARR, attachableComponents: STR_ARR, proceduralSpritePatterns: STR_ARR, voxelShapes: STR_ARR, customSprites: OBJ_ARR, models3d: OBJ_ARR, tiles: OBJ_ARR, audioChannels: OBJ },
    },
  },
  {
    name: 'capture_viewport',
    description: 'Captures a live WebGPU/WebGL2 PNG from a connected browser Pixer Workstation (optional roomId/viewMode/zLevel switch). Returns clean live=false metadata when headless.',
    annotations: ro('Capture Live Viewport'),
    inputSchema: {
      type: 'object',
      properties: { roomId: STR, viewMode: { type: 'string', enum: [...VALID_VIEW_MODES] }, zLevel: { type: 'number', minimum: 0, maximum: 7 } },
    },
    outputSchema: okOut({ live: BOOL, mimeType: STR, byteLength: NUM, roomId: { type: ['string', 'null'] }, viewMode: { type: ['string', 'null'] }, hint: STR }),
  },
  {
    name: 'edit_ecs',
    description: 'Executes transactional ECS mutations with schema validation and rollback: single command, atomic multi-command batch, undo, or redo.',
    annotations: rw('Edit ECS Project'),
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: { action: { type: 'string', enum: ['command', 'batch', 'undo', 'redo'] }, command: OBJ, commands: { type: 'array', items: OBJ, minItems: 1 }, label: STR },
    },
    outputSchema: okOut({ revision: NUM, summary: STR, errors: STR_ARR }),
  },
  {
    name: 'control_workbench',
    description: 'Controls a live browser Pixer Workstation (selection, focus, room, zLevel, slice cutaway, tool, gizmo, edit layer, snap, camera, viewMode, simRunning). Returns live=false cleanly when headless.',
    annotations: rw('Control Live Workstation', true),
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['get_state', 'set_selection', 'focus_entity', 'focus_selection', 'set_room', 'set_z_level', 'set_slice_cutaway', 'set_tool', 'set_gizmo', 'set_layer', 'set_snap', 'set_camera', 'reset_camera', 'set_view_mode', 'set_sim_running'],
        },
        entityIds: STR_ARR, entityId: STR, roomId: STR, zLevel: { type: 'number', minimum: 0, maximum: 7 },
        mode: STR, tool: { type: 'string', enum: ['select', 'brush', 'rect', 'fill', 'erase', 'eyedropper', 'stamp', 'pan'] },
        layer: { type: 'string', enum: ['ground', 'wall', 'decor', 'voxel3d'] },
        stepPx: NUM, x: NUM, y: NUM, zoom: NUM, viewMode: { type: 'string', enum: [...VALID_VIEW_MODES] }, running: BOOL,
      },
    },
    outputSchema: okOut({ live: BOOL, action: STR, state: { type: ['object', 'null'] }, hint: STR }),
  },
  {
    name: 'manage_project',
    description: 'Exports or loads validated EcsProjectV2 documents, lists/loads built-in flagship cartridges, and saves/loads local project JSON files via host hooks.',
    annotations: rw('Manage ECS Project'),
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: { action: { type: 'string', enum: ['export_json', 'list_builtins', 'load_builtin', 'load_json', 'save_file', 'load_file'] }, builtinId: STR, projectJson: {}, filePath: STR },
    },
    outputSchema: okOut({ action: STR, revision: NUM }),
  },
  {
    name: 'manage_audio_manifest',
    description: 'Inspects or updates project.audioManifest for external .opus/.mp3/.m4a CDN/static cues (strict safe-URL validation, zero procedural synth, single Undo step).',
    annotations: rw('Manage Audio Manifest'),
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['get', 'set', 'upsert_cue', 'remove_cue'] },
        manifest: { type: 'object', properties: { baseUrl: STR, bgm: { type: 'object', additionalProperties: STR }, sfx: { type: 'object', additionalProperties: STR }, tactile: { type: 'object', additionalProperties: STR } } },
        merge: BOOL, channel: { type: 'string', enum: ['sfx', 'bgm', 'tactile'] }, key: { type: 'string', description: AUDIO_KEYS_HINT }, url: STR,
      },
    },
    outputSchema: okOut({ revision: NUM, manifest: OBJ, allowedKeys: OBJ }),
  },
  {
    name: 'verify_world_reachability',
    description: 'Runs deterministic reachability & soft-lock proof: 2D multi-room BFS + key/switch solver, 3D multi-story voxel BFS across stairs/ramps/arches, or 2D action platformer jump/grapple kinematics.',
    annotations: ro('Verify World Reachability'),
    inputSchema: {
      type: 'object',
      properties: { mode: { type: 'string', enum: ['2d', '3d', 'action'] }, heroEntityId: STR, goalEntityIds: STR_ARR },
    },
    outputSchema: { type: 'object', required: ['mode', 'pass'], properties: { mode: STR, pass: BOOL }, additionalProperties: true },
  },
  {
    name: 'critique_cutscene',
    description: 'Runs the 60Hz headless scout & 5-axis mathematical cinematography critic oracle on a cutsceneId (occlusion, Rule-of-Thirds/Toric framing, 180-deg continuity, dramaturgy, spring handback) + ASCII storyboard.',
    annotations: ro('Critique Cutscene Aesthetics'),
    inputSchema: { type: 'object', required: ['cutsceneId'], properties: { cutsceneId: STR } },
    outputSchema: okOut({ overallScore: NUM, grade: STR, pass: BOOL, asciiStoryboard: STR_ARR }),
  },
  {
    name: 'run_playtest',
    description: 'Executes a deterministic 60Hz headless playtest with timed input keypoints and structured assertions (reach_entity, reach_rect, global_gte, score_gte, event_fired, no_nan_positions).',
    annotations: ro('Run Scripted Playtest'),
    inputSchema: {
      type: 'object',
      required: ['plan'],
      properties: {
        plan: {
          type: 'object',
          required: ['maxFrames', 'keypoints', 'assertions'],
          properties: { maxFrames: { type: 'number', minimum: 1, maximum: 3600 }, keypoints: OBJ_ARR, assertions: OBJ_ARR, watchActorIds: STR_ARR, sampleEveryFrames: NUM },
        },
      },
    },
    outputSchema: okOut({ framesSimulated: NUM, assertions: OBJ_ARR, failureHints: STR_ARR }),
  },
  {
    name: 'audit_assets',
    description: 'Audits customSprites, models3d, tileDefs, entity/prefab sprite & model references, audioManifest coverage, assetSpec slot gaps, and optional read-only PNG quality oracle checks.',
    annotations: ro('Audit Project Assets'),
    inputSchema: {
      type: 'object',
      properties: {
        pngBase64: STR,
        origin: { type: 'string', enum: [...ECS_ASSET_ORIGINS] },
        role: { type: 'string', enum: [...ECS_ASSET_ROLES] },
        sheetCols: { type: 'number', minimum: 1, maximum: 64 },
        sheetRows: { type: 'number', minimum: 1, maximum: 64 },
        requireTransparency: BOOL,
        checkEdgeClipping: BOOL,
        paletteId: { type: 'string', enum: [...VALID_FORGE_PALETTES] },
      },
      additionalProperties: false,
    },
    outputSchema: okOut({ revision: NUM, counts: OBJ, brokenSpriteRefs: OBJ_ARR, brokenModelRefs: OBJ_ARR, audioCoverage: OBJ, assetSpecGaps: OBJ, imageQuality: OBJ }),
  },
  {
    name: 'ingest_image',
    description: 'Decodes a bounded base64 PNG (<= 16 MiB, <= 4096x4096), enforces Anti-Slop origin policy & AssetQualityOracle gate, runs Pixel Forge Oklab+Bayer4 baking OR 1:1 lossless human spritesheet slicing (with numbered contact sheet image block), optionally upgrades assetSpec.slots[slotId], and commits atomically in 1 Undo step.',
    annotations: rw('Ingest External Image'),
    inputSchema: {
      type: 'object',
      required: ['pngBase64'],
      properties: {
        pngBase64: STR, id: STR, name: STR,
        mode: { type: 'string', enum: ['forge', 'human_lossless_sheet'] },
        origin: { type: 'string', enum: [...ECS_ASSET_ORIGINS] },
        role: { type: 'string', enum: [...ECS_ASSET_ROLES] },
        slotId: STR,
        strictQuality: BOOL,
        tags: STR_ARR,
        profile: { type: 'string', enum: [...VALID_IMAGE_PROFILES] },
        paletteId: { type: 'string', enum: [...VALID_FORGE_PALETTES] },
        targetWidth: { type: 'number', minimum: 8, maximum: 256 }, targetHeight: { type: 'number', minimum: 8, maximum: 256 },
        sheetCols: { type: 'number', minimum: 1, maximum: 16 }, sheetRows: { type: 'number', minimum: 1, maximum: 16 },
        registerPrefab: BOOL, prefabCategory: STR, tileLayer: { type: 'string', enum: [...VALID_TILE_LAYERS] },
        tileWidth: { type: 'number', minimum: 8, maximum: 256 }, tileHeight: { type: 'number', minimum: 8, maximum: 256 },
        margin: { type: 'number', minimum: 0 }, spacing: { type: 'number', minimum: 0 },
        skipEmpty: BOOL, maxCells: { type: 'number', minimum: 1, maximum: 128 },
        softGradeStrength: { type: 'number', minimum: 0, maximum: 0.55 },
        cellTags: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              id: STR, name: STR, role: STR, tags: STR_ARR,
              createTileLayer: { type: 'string', enum: [...VALID_TILE_LAYERS] },
              solid: BOOL, createPrefab: BOOL,
            },
          },
        },
        returnContactSheet: BOOL,
      },
    },
    outputSchema: okOut({ revision: NUM, mode: STR, createdSpriteIds: STR_ARR, quality: OBJ, warnings: STR_ARR }),
  },
  {
    name: 'ingest_glb',
    description: 'Decodes a bounded base64 binary GLB v2 (<= 16 MiB, <= 65536 verts), converts Y-Up to Z-Up, extracts embedded PNG texture & PBR params, registers customSprite + model3d, and optionally spawns a 3D entity in 1 Undo step.',
    annotations: rw('Ingest External GLB'),
    inputSchema: {
      type: 'object',
      required: ['glbBase64'],
      properties: {
        glbBase64: STR, modelId: STR, name: STR, targetHeightPx: { type: 'number', minimum: 4, maximum: 512 }, spriteId: STR,
        spawnEntity: { type: 'object', properties: { entityId: STR, roomId: STR, x: NUM, y: NUM, z: NUM, yaw: NUM, tag: STR } },
      },
    },
    outputSchema: okOut({ revision: NUM, modelId: STR, stats: OBJ, warnings: STR_ARR }),
  },
  {
    name: 'import_map',
    description: 'Imports an industry-standard LDtk (.ldtk) or Tiled (.tmj/.json, CSV or Base64 zlib/gzip) map atomically in 1 Undo step and runs automatic BFS reachability proof.',
    annotations: rw('Import External Map'),
    inputSchema: {
      type: 'object',
      required: ['jsonText'],
      properties: { format: { type: 'string', enum: ['auto', 'ldtk', 'tiled'] }, jsonText: STR, sourceName: STR, replaceWorldMap: BOOL, wallExtrudeH: { type: 'number', minimum: 8, maximum: 48 } },
    },
    outputSchema: okOut({ revision: NUM, format: STR, rooms: NUM, reachability: OBJ }),
  },
  {
    name: 'manage_asset_pack',
    description: 'Installs a built-in starter pack (horror/visual_novel/dungeon) or custom PixerAssetPackManifest atomically in 1 Undo step, or exports the active project as a portable asset pack.',
    annotations: rw('Manage Asset Pack'),
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['install', 'export'] },
        builtinGenre: { type: 'string', enum: ['horror', 'visual_novel', 'dungeon'] },
        packJson: {}, applyAtmosphere: BOOL, id: STR, name: STR,
        genre: { type: 'string', enum: ['horror', 'visual_novel', 'dungeon', 'scifi', 'universal'] },
      },
    },
    outputSchema: okOut({ revision: NUM, packId: STR, pack: OBJ }),
  },
  {
    name: 'get_edit_history',
    description: 'Returns the active EcsStudioSession revision number, canUndo/canRedo flags, and committed edit history.',
    annotations: ro('Get Edit History'),
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: { type: 'object', required: ['revision', 'canUndo', 'canRedo', 'history'], properties: { revision: NUM, canUndo: BOOL, canRedo: BOOL, history: OBJ_ARR } },
  },
];

export const PIXER_MCP_RESOURCES: readonly McpResourceDescriptor[] = [
  { uri: 'pixer://grammar', name: 'Pixer Editor Command Grammar', description: 'Full 54-command EcsStudioCommand catalog, components, voxel shapes, sprites, tiles, and audio channels.', mimeType: 'application/json' },
  { uri: 'pixer://project/semantics', name: 'Active Project Scene Semantics', description: 'Compact spatial topology report for the active ECS project.', mimeType: 'application/json' },
  { uri: 'pixer://project/audio', name: 'Active Project Audio Manifest', description: 'Active external audioManifest bindings and allowed sfx/bgm/tactile keys.', mimeType: 'application/json' },
];

export const PIXER_MCP_RESOURCE_TEMPLATES: readonly McpResourceTemplateDescriptor[] = [
  { uriTemplate: 'pixer://room/{roomId}/ascii', name: 'Room 2D ASCII Blueprint', description: 'Compact 2D ASCII blueprint of a WorldMap room.', mimeType: 'text/plain' },
  { uriTemplate: 'pixer://room/{roomId}/slice/{zLevel}', name: 'Room 3D Voxel Slice ASCII', description: 'Single-story (zLevel 0..7) 3D voxel slice ASCII view of a WorldMap room.', mimeType: 'text/plain' },
];

export const PIXER_MCP_PROMPTS: readonly McpPromptDescriptor[] = [
  {
    name: 'build_hd2d_room',
    description: 'Guided workflow to design, stamp, populate, light, and verify an HD-2D room in a single atomic batch.',
    arguments: [
      { name: 'theme', description: 'Visual theme or biome (e.g. obsidian_crypt, emerald_sanctuary).', required: false },
      { name: 'roomId', description: 'Target room ID to create or update.', required: false },
      { name: 'cols', description: 'Room width in tiles (default 22).', required: false },
      { name: 'rows', description: 'Room height in tiles (default 14).', required: false },
    ],
  },
  {
    name: 'fix_reachability_softlock',
    description: 'Diagnoses unreachable rooms, portals, goals, or 3D decks and applies a minimal atomic fix verified by BFS.',
    arguments: [
      { name: 'mode', description: 'Verification mode: 2d, 3d, or action.', required: false },
      { name: 'roomId', description: 'Optional room ID to inspect first.', required: false },
    ],
  },
  {
    name: 'polish_cutscene',
    description: 'Iteratively audits and refines a Phase 5 Auteur cutscene until 5-axis aesthetic score >= 85 with zero wall occlusion.',
    arguments: [{ name: 'cutsceneId', description: 'Cutscene ID in project.cutscenes.', required: false }],
  },
  {
    name: 'ingest_external_assets',
    description: 'Closed-loop pipeline for ingesting external PNG sprites/tiles, GLB 3D props, and external audio cues, then auditing references.',
    arguments: [
      { name: 'assetKind', description: 'Focus asset type: image, glb, map, or audio.', required: false },
      { name: 'paletteId', description: 'Optional Pixel Forge palette lock ID.', required: false },
    ],
  },
];

export interface McpPromptContext { projectId: string; title: string; roomIds: readonly string[]; cutsceneIds: readonly string[]; }

const optArg = (args: Record<string, unknown>, key: string, fallback: string): string =>
  typeof args[key] === 'string' && (args[key] as string).trim().length > 0 ? (args[key] as string).trim() : fallback;

export function buildMcpPromptResult(name: string, args: Record<string, unknown>, ctx: McpPromptContext): McpPromptGetResult | null {
  const roomsText = ctx.roomIds.length > 0 ? ctx.roomIds.join(', ') : '(none yet)';
  const cutscenesText = ctx.cutsceneIds.length > 0 ? ctx.cutsceneIds.join(', ') : '(none yet)';
  const userMsg = (description: string, lines: string[]): McpPromptGetResult => ({
    description,
    messages: [{ role: 'user', content: { type: 'text', text: lines.join('\n') } }],
  });

  switch (name) {
    case 'build_hd2d_room': {
      const theme = optArg(args, 'theme', 'obsidian_crypt');
      const roomId = optArg(args, 'roomId', 'new_chamber');
      const cols = optArg(args, 'cols', '22');
      const rows = optArg(args, 'rows', '14');
      return userMsg(`Build and verify an HD-2D room (${roomId}) for "${ctx.title}".`, [
        `Active Pixer project: "${ctx.title}" (${ctx.projectId}). Existing rooms: ${roomsText}.`,
        `Goal: Author a cohesive ${cols}x${rows} HD-2D room "${roomId}" with theme "${theme}".`,
        '1. Call `get_editor_grammar` and `inspect_scene(mode="catalog_summary")` to inspect available tiles, prefabs, and custom sprites.',
        '2. Commit room layout, extruded walls, dynamic lighting props, and portals in ONE atomic `edit_ecs(action="batch")` call.',
        '3. Verify reachability with `verify_world_reachability`, inspect `inspect_scene(mode="room_ascii")`, and capture live PNG via `capture_viewport`.',
      ]);
    }
    case 'fix_reachability_softlock': {
      const mode = optArg(args, 'mode', 'auto');
      const roomId = optArg(args, 'roomId', ctx.roomIds[0] ?? '');
      return userMsg(`Diagnose and repair reachability soft-locks in "${ctx.title}".`, [
        `Active Pixer project: "${ctx.title}" (${ctx.projectId}). Rooms: ${roomsText}.`,
        `1. Call \`verify_world_reachability\` (${mode === 'auto' ? 'auto mode' : `mode="${mode}"`}) to locate unreachable rooms, portals, keys, goals, or 3D stairs/ramps.`,
        `2. Inspect offending layout via \`inspect_scene(mode="room_ascii"${roomId ? `, roomId="${roomId}"` : ''})\` or \`mode="room_slice"\`.`,
        '3. Apply a minimal atomic fix via `edit_ecs(action="batch")` and re-verify until `pass: true` with zero diagnostics.',
      ]);
    }
    case 'polish_cutscene': {
      const cutsceneId = optArg(args, 'cutsceneId', ctx.cutsceneIds[0] ?? 'intro_cutscene');
      return userMsg(`Audit and polish cutscene "${cutsceneId}" in "${ctx.title}".`, [
        `Active Pixer project: "${ctx.title}" (${ctx.projectId}). Existing cutscenes: ${cutscenesText}.`,
        `1. Run \`critique_cutscene(cutsceneId="${cutsceneId}")\` to inspect the 5-axis aesthetic score, wall occlusion, Toric framing, 180-deg continuity, and ASCII storyboard.`,
        '2. Refine shots via `edit_ecs(action="command", command={ type: "upsert_cutscene", ... })` until `pass: true`, `overallScore >= 85`, and `occlusionScore === 100`.',
      ]);
    }
    case 'ingest_external_assets': {
      const assetKind = optArg(args, 'assetKind', 'image');
      const paletteId = optArg(args, 'paletteId', 'obsidian_dungeon');
      return userMsg(`Ingest and audit external ${assetKind} assets in "${ctx.title}".`, [
        `Active Pixer project: "${ctx.title}" (${ctx.projectId}). Target asset kind: ${assetKind}, palette: ${paletteId}.`,
        '1. Use `ingest_image` (Pixel Forge Oklab+Bayer4), `ingest_glb` (Y-Up->Z-Up 3D props), `import_map` (LDtk/Tiled), or `manage_audio_manifest` (safe external CDN cues).',
        '2. Run `audit_assets` to confirm zero broken sprite/model references and check audio cue coverage.',
        '3. If connected to a live Workstation, focus the asset with `control_workbench` and inspect via `capture_viewport`.',
      ]);
    }
    default:
      return null;
  }
}
