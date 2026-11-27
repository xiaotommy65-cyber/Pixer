# Pixer Agent-Native External Asset Factory (Architecture & Contributor Reference)

> **Purpose**: Reference architecture for how external AI generators (PixelLab MCP, Retro Diffusion, Meshy, Tripo3D, ElevenLabs SFX) and industry-standard authoring tools (Aseprite, LDtk, Tiled, Blockbench, Blender) flow through Pixer's DOM-free **Security & Style Convergence Gate** into `EcsStudioSession`, `PixerMcpProtocol`, `AgentBridge`, Workstation 2.0, and the native PBR `GpuEngine`.

---

## 1. End-to-End Architecture

```mermaid
flowchart LR
  subgraph Upstream["External AI Generators & Pro Tools"]
    ImgGen["2D Art\nPixelLab MCP · Retro Diffusion\nAseprite (.ase/.png)"]
    MeshGen["3D Models\nMeshy · Tripo3D\nBlockbench (.bbmodel) · Blender (.glb)"]
    MapGen["Level Maps\nLDtk (.ldtk) · Tiled (.tmj/.json)\nZIP Bundles"]
    AudGen["External Audio\nElevenLabs SFX · Freesound\nCloudflare R2 (.opus/.mp3)"]
  end

  subgraph Gate["Security & Style Convergence Gate (100% DOM-Free Core)"]
    PngDec["PngDecoder.ts\n16 MiB · 4096px · Zlib Bomb Guard"]
    Forge["PixelForgeProcessor.ts\nOklab + Bayer4 + 5 Bake Profiles"]
    GlbImp["GlbImporter.ts +\nGlbMaterialExtractor.ts\nY-Up->Z-Up · Embedded PNG · PBR"]
    MapImp["LdtkImporter / TiledImporter\nAsepriteParser / InteropBundleLoader"]
    AudSchema["EcsAudioSchema.ts\nisSafeAudioUrl · Channel Keys"]
  end

  subgraph Core["Transactional Authoring Core"]
    Session["EcsStudioSession.ts\n54 Commands · Atomic Undo/Redo"]
    Compiler["EcsCustomSpriteCompiler.ts\nLossless zlib rgba_b64"]
    Oracles["Verification Oracles\nEcsSpatialOracle3D · EcsCinematicOracle\nEcsPlaytestVerifier"]
  end

  subgraph Surfaces["Agent & Human Control Surfaces"]
    Mcp["PixerMcpProtocol.ts\nscripts/pixer-mcp.ts (stdio)\nworkers/api (/api/mcp)"]
    Bridge["AgentBridge.ts\nwindow.__PIXEL_ATELIER_AGENT__"]
    Workstation["Workstation 2.0 UI\nGlobal Drag-and-Drop · ExternalImportModal\nModelAtelier · Audio Bank UI"]
  end

  subgraph Runtime["Native PBR Runtime"]
    Host["EngineHost.ts\nSole UI Facade + Audio Facade"]
    AudioBank["ExternalAudioBank.ts\nLRU 64 Buffers · Zero Synth"]
    GPU["GpuEngine.ts\n8x 1024x1024 Texture2DArray\nWebGPU / WebGL2 / Canvas2D"]
  end

  ImgGen --> PngDec --> Forge --> Session
  MeshGen --> GlbImp --> Session
  GlbImp -. "embedded PNG" .-> PngDec
  MapGen --> MapImp --> Session
  AudGen --> AudSchema --> Session

  Mcp <--> Session
  Mcp <--> Oracles
  Bridge <--> Session
  Bridge <--> Oracles
  Workstation --> Session
  Workstation --> Host

  Session --> Compiler --> GPU
  Session --> Host
  Host --> AudioBank
  Host --> GPU
```

### Design Principles
1. **Single Convergence Funnel**: Both AI agents (via MCP / `AgentBridge`) and human creators (via Workstation 2.0 Global Drag-and-Drop, External Import Modal, Model Atelier, and Audio Bank UI) run the **exact same DOM-free TypeScript decoders, quantizers, and schema validators**.
2. **Atomic Transactions Everywhere**: Every external ingest—even multi-artifact ingests that emit custom sprites, animations, tileDefs, 3D models, prefabs, and spawned entities—commits via `EcsStudioSession.dispatchBatch(...)` as **one Undo/Redo entry**. Validation failure rolls back the entire transaction without dirtying the project.
3. **Style Coherence via Pixel Forge**: Raw high-resolution AI outputs are never dropped verbatim onto the pixel-art canvas. `PixelForgeProcessor` strips uniform backgrounds, crops opaque bounds, detects integer pixel blocks, snaps colors in perceptual **Oklab** space with **Bayer 4×4** dithering, and optionally synthesizes HD-2D beveled wall caps or dynamic point lights.
4. **Zero Procedural AI Synth Audio**: Pixer's `ExternalAudioBank` strictly forbids Web Audio oscillator synthesis. Audio is declarative (`project.audioManifest`) and streams/caches real external `.opus`/`.mp3`/`.m4a` assets with silent offline degradation.

---

## 2. Subsystem Reference

### 2.1 Pure-TS PNG Decoder & Pixel Forge Pipeline
- **Modules**:
  - `src/core/interop/PngDecoder.ts` — Pure-TS, DOM-free PNG decoder (`decodePngRgba`) and CRC32-valid encoder (`encodeRgbaToPng`) backed by `fflate` (`unzlibSync`/`zlibSync`). Supports 8-bit Gray (`0`), RGB (`2`), Indexed+PLTE+tRNS (`3`), GrayA (`4`), and RGBA (`6`) across all 5 PNG scanline filters (`None`, `Sub`, `Up`, `Average`, `Paeth`).
  - `src/core/interop/PixelForgeQuantizer.ts` — Edge flood-fill background stripping (`stripEdgeBackgroundRgba`), opaque bounding-box crop (`cropOpaqueBoundsRgba`), integer pixel-block detector (`detectPixelBlockSize`), grid-majority/lossless downscaling (`downscaleToPixelGridRgba`), Oklab quantization (`true_color`, `adaptive_kmeans`, `palette_lock`) + Bayer 4×4 dithering, and 1px silhouette outline (`applyRgbaOutline`).
  - `src/core/interop/PixelForgeBakeProfiles.ts` & `PixelForgeProcessor.ts` — High-level baking profiles (`billboard_actor`, `wall_top_side`, `emissive_light_prop`, `portrait_160x192`, `custom`), sprite-sheet slicing (`sheetCols × sheetRows` → auto-built `AnimationStateMachineDef`), bright-pixel light synthesis (`detectEmissiveLightFromRgba`), beveled wall top-cap synthesis (`synthesizeWallTopCapRgba`), and atomic command emission (`buildPixelForgeCommitCommands`).
  - `src/core/ecs/EcsCustomSpriteCompiler.ts` — Encodes forged RGBA buffers as lossless zlib-compressed Base64 (`kind: 'rgba_b64'`) and hot-compiles them into `TextureAtlas` (8-page `1024×1024` `Texture2DArray` pool).
- **Canonical Oklab Palettes** (`PIXEL_FORGE_PALETTES`): `asylum_horror` (16), `obsidian_dungeon` (16), `cozy_vn` (24), `cyber_neon` (16), `endesga_32` (32).

### 2.2 GLB 3D Mesh & Embedded PBR Material Pipeline
- **Modules**:
  - `src/core/interop/GlbImporter.ts` — Binary glTF 2.0 (`.glb`) parser validating `glTF` magic (`0x46546c67`), version `2`, `JSON` (`0x4e4f534a`) and `BIN\0` (`0x004e4942`) chunks, node transforms, and indexed triangle meshes. Converts canonical glTF Y-Up right-handed coordinates & winding to Pixer Z-Up via `convertGlbYUpToPixerZUp` (`src/core/math/Perspective3DMath.ts`). Also exports `buildSampleTexturedGlbCube()` for deterministic headless tests.
  - `src/core/interop/GlbMaterialExtractor.ts` — Inspects the primary glTF material's `pbrMetallicRoughness` (`baseColorFactor` → `#rrggbb` tint when non-white, `roughnessFactor` default `0.58`, `metallicFactor` default `0.1`, `emissiveFactor` max channel `0..1`) and resolves `baseColorTexture` → `textures[].source` → `images[]`. Extracts embedded PNG bytes from `bufferView` (strictly bounds-checked) or `data:image/png;base64,...`, decodes via `decodePngRgba`, fits to sprite bounds via `fitRgbaToSpriteBounds`, and emits an `EcsCustomSpriteDef` (`id: glb_tex_<modelId>`, `kind: 'rgba_b64'`). Unsupported DOM-free formats (JPEG/WebP) append a non-fatal warning to `warnings[]` instead of throwing.
  - `src/core/interop/BbmodelImporter.ts` — Blockbench `.bbmodel` cuboid importer (`ImportedModel3DDef` with hierarchical parts and animation clips).
  - `src/core/ecs/EcsModel3D.ts` — Zero-GC GPU emitters for both cuboid rigs and `rawMesh` glTF assets.

### 2.3 External Map & Archive Interop
- **Modules**: `src/core/interop/{LdtkImporter,TiledImporter,AsepriteParser,InteropBundleLoader,PixerAssetPack,InteropTypes}.ts` and browser worker offload `src/workers/interop.worker.ts` + `src/ui/InteropWorkerClient.ts`.
- **Automatic Verification**: `import_external_map` converts LDtk/Tiled JSON into `EcsStudioCommand`s (`buildInteropStudioCommands`), commits atomically, and immediately returns `analyzeWorldMapReachability` BFS diagnostics.

### 2.4 Transactional Audio Manifest & External Audio Bank
- **Modules**:
  - `src/core/ecs/EcsAudioSchema.ts` — 100% DOM-free schema & validator (`validateAudioManifest`) for `EcsProjectV2.audioManifest`, defining exact channel registries:
    - `ECS_AUDIO_SFX_KEYS` (13 `SoundPreset` keys): `jump`, `star`, `stomp`, `hurt`, `laser`, `key`, `win`, `bounce`, `explode`, `ignite`, `snap`, `charge`, `rail`.
    - `ECS_AUDIO_BGM_KEYS` (4 `BgmTheme` keys): `meadow`, `starlight`, `dungeon`, `boss`.
    - `ECS_AUDIO_TACTILE_KEYS` (6 `TactileSwitchProfile` keys): `face`, `dpad`, `bumper`, `system`, `ui`, `stick`.
  - `src/core/ecs/EcsStudioAudioHandlers.ts` & `EcsStudioSession.ts` — Adds 3 transactional commands (`set_audio_manifest`, `upsert_audio_cue`, `remove_audio_cue`) to `EcsStudioCommand` and `ECS_COMMAND_CATALOG` (category `'assets'`, total **54 commands** with 100% catalog parity) plus `session.getAudioManifest()`.
  - `src/core/runtime/EngineHost.ts` — Sole UI-facing audio facade (`loadAudioManifest`, `getAudioManifest`, `previewAudioSfx`, `previewAudioBgm`) so `src/ui/` never touches `ExternalAudioBank` or `runner` directly.
  - `src/core/audio/ExternalAudioBank.ts` (legacy alias `ToySynth.ts`) — Decodes external SFX on demand into a bounded LRU `AudioBuffer` cache (`MAX_CACHED_BUFFERS = 64`) with per-preset cooldown throttling (`32–180 ms`) and streams BGM via `HTMLAudioElement` with pause-muffle ducking.

### 2.5 Agent & Workstation Surfaces
- **MCP Protocol** (`src/core/ai/PixerMcpProtocol.ts`, `scripts/pixer-mcp.ts`, `workers/api/src/index.ts`):
  - Exposes `ingest_external_image`, `ingest_external_glb`, `import_external_map`, `upsert_audio_cue`, `set_audio_manifest`, `remove_audio_cue`, `get_audio_manifest`, alongside inspection (`describe_editor_grammar`, `get_scene_semantics`, `query_entities_in_box`, `get_room_ascii`, `get_room_slice_ascii`, `list_custom_sprites`, `list_models_3d`, `list_prefabs`) and verification (`analyze_world_map`, `analyze_world_map_3d`, `analyze_reachability`, `critique_cutscene_aesthetics`, `run_scripted_playtest`) tools over JSON-RPC 2.0 stdio and Edge `/api/mcp`.
- **Browser Agent Bridge** (`src/core/ai/AgentBridge.ts` → `window.__PIXEL_ATELIER_AGENT__`):
  - Mirrors ECS authoring, spatial/cinematic/playtest oracles, and exposes `workbench.captureViewportPng()` + camera/room/Z-slice controls for live visual verification.
- **Workstation 2.0 UI** (`src/ui/EcsWorkbenchView.ts`, `ExternalImportModalView.ts`, `PixelForgeImportTab.ts`, `ModelAtelierModalView.ts`, Audio Bank UI):
  - Global Drag-and-Drop routes dropped `.png`, `.glb`, `.bbmodel`, `.ase`/`.aseprite`, `.ldtk`, `.tmj`/`.json`, and `.zip` files directly into the same convergence gate and transactional session.

---

## 3. Security Bounds & Non-Negotiable Invariants

All external bytes are treated as untrusted input. Every limit below is enforced in pure core code and guarded by headless tests (`scripts/sim/ArchitectureTests.ts`, `Interop.test.ts`, `Model3DInterop.test.ts`, `CloudOffload.test.ts`).

| Surface / Module | Constant / Guard | Exact Bound / Rule |
|---|---|---|
| **PNG Decoder** (`PngDecoder.ts`) | `MAX_PNG_BYTES` | `16 * 1024 * 1024` (16 MiB raw/IDAT cap) |
| | `MAX_PNG_DIMENSION` | `4096` px max width or height |
| | `MAX_PNG_PIXELS` | `4096 * 4096` (`16,777,216` pixels); pre/post-inflate zlib bomb check + `89 50 4E 47 0D 0A 1A 0A` signature check |
| **Pixel Forge / Sprites** (`PixelForgeQuantizer.ts`, `InteropTypes.ts`) | `clampPixelForgeDim` | `8..256` px per compiled `EcsCustomSpriteDef` |
| | Sheet grid & IDs | `sheetCols` / `sheetRows` clamped `1..16`; `sanitizeInteropId` enforces `/^[a-zA-Z0-9_-]{2,64}$/` |
| **GLB Importer** (`GlbImporter.ts`, `GlbMaterialExtractor.ts`) | `MAX_GLB_BYTES` | `16 * 1024 * 1024` (16 MiB) |
| | `MAX_GLB_VERTICES` | `65,536` vertices |
| | `MAX_GLB_INDICES` | `196,608` indices |
| | Node tree & embedded buffers | `MAX_GLTF_NODES = 4096`, `MAX_GLTF_NODE_DEPTH = 64`; embedded `bufferView` slices strictly bounds-checked against `buffers[]` and `MAX_GLB_BYTES` |
| **Blockbench Importer** (`BbmodelImporter.ts`) | `MAX_BBMODEL_BYTES` / `MAX_BBMODEL_ELEMENTS` | `8 * 1024 * 1024` (8 MiB) / `512` cuboid elements |
| **ZIP Archive Loader** (`InteropBundleLoader.ts`) | `MAX_ZIP_ARCHIVE_BYTES` / `MAX_ZIP_ENTRIES` | `16 MiB` archive / `256` files |
| | `MAX_ZIP_ENTRY_BYTES` / `MAX_ZIP_TOTAL_BYTES` | `8 MiB` per entry / `32 MiB` decompressed total |
| | `isSafeArchiveEntryPath` | Rejects `..`, leading `/` or `\`, drive letters (`C:`), NUL (`\0`), and paths `> 512` chars |
| **Audio URLs & Cache** (`ExternalAudioBank.ts`, `EcsAudioSchema.ts`) | `isSafeAudioUrl` | Max `2048` chars; allows ONLY `https:`, `http:`, `./...`, or `/...`; **rejects** `javascript:`, `data:`, `file:`, protocol-relative `//`, and `..` traversal |
| | `MAX_CACHED_BUFFERS` | `64` decoded `AudioBuffer` entries (LRU eviction) |
| **MCP Stdio Transport** (`scripts/pixer-mcp.ts`) | `MAX_MCP_FRAME_BYTES` | `16 * 1024 * 1024` (16 MiB) per JSON-RPC frame; UTF-8 byte-accurate `Content-Length` + newline framing |
| **Global Engine Mandates** (`ArchitectureTests.ts`) | Code Execution | **Zero `eval()`** and **zero `new Function()`** across the entire codebase |
| | Audio Mandate | **Zero procedural AI synth** (`createOscillator` banned in `ExternalAudioBank.ts`) |
| | Layer Isolation | `src/core/{ai,cloud,ecs,editor,hal,input,interop,math,runtime,sim,types}/`, `src/assets/`, and `src/game/` stay **100% DOM-free** and never import `src/ui/` or `@capacitor/*`; `src/ui/` uses `EngineHost` only (never `.runner`) |
| | Game-Agnostic Core | **Zero** game-specific hardcoding (`PA-14`, `PA-15`, etc.) in `src/core/ecs/` or `src/ui/` |

---

## 4. Contributor Workflow & Verification Gate

When extending the Asset Factory (adding a new importer, baking profile, MCP tool, or audio channel):

1. **Keep decoders pure**: Put binary parsing, decompression, and quantization in `src/core/interop/` (100% DOM-free, bounded memory).
2. **Express state changes as `EcsStudioCommand`s**: Add to `EcsStudioCommand` and `ECS_COMMAND_CATALOG` in `src/core/ecs/EcsStudioSession.ts` with full Undo/Redo parity, then expose through `PixerMcpProtocol.ts` and `AgentBridge.ts`.
3. **Never bypass `EngineHost` from UI**: Any playback, preview, or runtime reload from `src/ui/` must call a typed `EngineHost` facade method and clean up DOM listeners via `AbortController` + `public destroy()`.
4. **Add headless tests in `scripts/sim/`** (never inside `src/`).
5. **Run the full verification gate** before committing (PowerShell 5.1 syntax using `;`):
   ```powershell
   bun run audit -- --strict; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
   bun run lint; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
   bun run sim; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
   npm run test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
   ```
