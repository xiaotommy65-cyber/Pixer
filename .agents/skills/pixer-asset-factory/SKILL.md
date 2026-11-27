---
name: pixer-asset-factory
description: Orchestrates Multi-MCP external asset creation and closed-loop HD-2D game assembly by combining Pixer's Wave 8 MCP tools (ingest_external_image, ingest_external_glb, import_external_map, upsert_audio_cue/set_audio_manifest) with external AI generators (PixelLab MCP, Retro Diffusion, Meshy, Tripo3D, ElevenLabs SFX) and pro authoring tools (Aseprite, LDtk, Tiled, Blockbench, Blender), then verifying reachability, cinematography, playtest assertions, and rendered viewport PNGs.
---

# Pixer Multi-MCP External Asset Factory

Use this skill whenever an AI agent needs to generate or source external 2D pixel sprites, 3D `.glb` meshes, LDtk/Tiled tilemaps, or external `.opus`/`.mp3` audio cues and assemble them into a verified, playable Pixer HD-2D ECS game.

## 1. Prerequisites & Core Rules

- **Connect Pixer MCP**: Start or configure `pixer-ecs` from `.agents/mcp_config.json` (`node --experimental-strip-types scripts/pixer-mcp.ts`, or `npm run mcp -- --project path/to/project.json`).
- **Discover live grammar first**: Call `describe_editor_grammar` and `get_scene_semantics` before authoring so you know the exact active `customSprites`, `models3d`, `tiles`, `prefabs`, and `EcsStudioCommand` catalog (54 transactional commands).
- **Atomic Undo/Redo parity**: Every Wave 8 ingest tool commits through `EcsStudioSession.dispatchBatch` as **1 atomic Undo step** (`undo` reverts the entire ingest cleanly if verification fails).
- **Non-negotiable mandates**:
  - **Zero procedural AI synth audio**: NEVER synthesize beeps or Web Audio oscillators. Always bind real external `.opus`/`.mp3`/`.m4a` assets hosted on HTTPS/R2 CDN or relative static paths via `upsert_audio_cue` / `set_audio_manifest`.
  - **Zero `eval()` / pure data-driven ECS**: Keep all gameplay in transactional `EcsStudioCommand`s, prefabs, world rules, and sandboxed EventGraph scripts.
  - **Single native PBR GPU renderer**: Every ingested sprite and 3D model automatically compiles into Pixer's 8-page `1024×1024` `Texture2DArray` Atlas Pool and renders via `GpuEngine`.

---

## 2. Wave 8 Asset Factory MCP Tool Quick Reference

| MCP Tool | Upstream Sources | What It Commits (1 Atomic Undo Step) |
|---|---|---|
| `ingest_external_image` | PixelLab MCP, Retro Diffusion, Aseprite PNG export, Midjourney/Flux PNG | Decodes base64 PNG (`PngDecoder`, `<= 16 MiB`, `<= 4096×4096`) → runs Pixel Forge (`sprite` / `wall_pair` / `prop_emissive` / `portrait` / `tileset`) → `customSprites` (`rgba_b64`) + optional `AnimationStateMachineDef`, `tileDef`, or `prefab` (+ auto-detected `light` for `prop_emissive`). |
| `ingest_external_glb` | Meshy, Tripo3D, Blockbench `.glb`, Blender glTF 2.0 export | Validates binary GLB v2 (`<= 16 MiB`, `<= 65,536` verts) → converts Y-Up → Pixer Z-Up + extracts embedded PNG baseColorTexture (`glb_tex_<modelId>`) & PBR `roughness`/`metallic`/`tint`/`emissive` → `customSprites` + `models3d` + optional entity spawn. |
| `import_external_map` | LDtk (`.ldtk`), Tiled (`.tmj`/`.json`) | Imports rooms, tile layers, portals, and entities into `worldMap` + runs automatic multi-room BFS reachability proof. |
| `upsert_audio_cue` | ElevenLabs SFX, Freesound, Cloudflare R2 CDN | Validates safe URL (`isSafeAudioUrl`) + channel (`sfx` / `bgm` / `tactile`) + key (`SoundPreset` / `BgmTheme` / `TactileSwitchProfile`) → updates `project.audioManifest`. |
| `set_audio_manifest` | Bulk CDN audio pack / R2 manifest | Validates and replaces or merges (`merge: true`) `baseUrl`, `bgm`, `sfx`, and `tactile` maps on `project.audioManifest`. |
| `remove_audio_cue` | Cleanup | Removes a single cue key from `sfx`, `bgm`, or `tactile` in `project.audioManifest`. |
| `get_audio_manifest` | Inspection | Returns the active `project.audioManifest` and allowed channel keys. |

### Pixel Forge Profiles for `ingest_external_image`

| MCP Profile | Internal Baking Profile | Default Target | Auto-Registration |
|---|---|---|---|
| `sprite` | `billboard_actor` | `48×64`, bg strip, opaque crop, 1px `#090b12` outline | `customSprites` (+ `animations` if `sheetCols`/`sheetRows` > 1) + upright 3D Billboard `prefab` |
| `wall_pair` | `wall_top_side` | `32×32`, auto-synthesizes beveled top-cap + side facade | 2 `customSprites` + solid extruded `wall` `tileDef` (`extrudeH: 28`) |
| `prop_emissive` | `emissive_light_prop` | `32×32`, bg strip, crop, bright-pixel light detector | `customSprites` + `prefab` with dynamic `light` + Pass 2 Bloom `emissive` |
| `portrait` | `portrait_160x192` | `160×192`, Oklab 64-color adaptive k-means + Bayer4 | `customSprites` ready for Pass 1B cutscene/dialogue portraits |
| `tileset` | `custom` (grid slice) | `32×32` (or custom `8..256`), `sheetCols` × `sheetRows` | Multiple `customSprites` + optional `tileDef` entries (`ground`/`wall`/`decor`) |

Built-in Oklab palettes (`paletteId`): `obsidian_dungeon`, `asylum_horror`, `cozy_vn`, `cyber_neon`, `endesga_32`.

---

## 3. Closed-Loop Multi-MCP Tool Recipes

### Recipe 1: PixelLab MCP / Retro Diffusion 2D Sprite Sheet → `ingest_external_image` → Hero/NPC Prefab

1. **Generate externally** (e.g. PixelLab MCP or Retro Diffusion): request a 4-column × 1-row idle/walk sprite sheet PNG on a flat contrasting background, and read the resulting base64 PNG string.
2. **Ingest & bake atomically in Pixer**:
```json
{
  "tool": "ingest_external_image",
  "arguments": {
    "id": "npc_lantern_keeper",
    "name": "Lantern Keeper",
    "pngBase64": "<BASE64_PNG_FROM_PIXELLAB_OR_RETRO_DIFFUSION>",
    "profile": "sprite",
    "paletteId": "obsidian_dungeon",
    "targetWidth": 48,
    "targetHeight": 64,
    "sheetCols": 4,
    "sheetRows": 1,
    "registerPrefab": true,
    "prefabCategory": "actor"
  }
}
```
3. **Instantiate in a room (or bind as hero)**:
```json
{
  "tool": "dispatch_ecs_command",
  "arguments": {
    "command": {
      "type": "instantiate_prefab",
      "prefabId": "prefab_npc_lantern_keeper",
      "entityId": "keeper_01",
      "roomId": "sanctum_hall",
      "x": 224,
      "y": 192,
      "z": 0
    }
  }
}
```
4. **Verify**: Call `list_custom_sprites` and `list_prefabs` to confirm `rgba_b64` registration and linked instance count.

---

### Recipe 2: Meshy / Tripo3D / Blockbench `.glb` → `ingest_external_glb` → HD-2D 3D Landmark Prop

1. **Generate or export `.glb` externally** (Meshy, Tripo3D, Blockbench, or Blender glTF 2.0 binary with embedded PNG baseColorTexture, kept under `16 MiB` and `65,536` vertices). Encode the `.glb` bytes to base64.
2. **Ingest, extract embedded PNG texture + PBR params, and spawn in 1 atomic Undo step**:
```json
{
  "tool": "ingest_external_glb",
  "arguments": {
    "modelId": "obelisk_monolith",
    "name": "Runed Obsidian Obelisk",
    "glbBase64": "<BASE64_GLB_FROM_MESHY_TRIPO_OR_BLOCKBENCH>",
    "targetHeightPx": 96,
    "spawnEntity": {
      "entityId": "landmark_obelisk_01",
      "roomId": "sanctum_hall",
      "x": 288,
      "y": 160,
      "z": 0,
      "yaw": 15,
      "tag": "prop"
    }
  }
}
```
- Pixer automatically converts glTF Y-Up coordinates & winding to Pixer Z-Up (`convertGlbYUpToPixerZUp`), extracts embedded PNG textures to `glb_tex_obelisk_monolith` (`EcsCustomSpriteDef` `rgba_b64`), and preserves `baseColorFactor` tint, `roughnessFactor`, `metallicFactor`, and `emissiveFactor`.
- If the source `.glb` embeds JPEG/WebP instead of PNG, Pixer emits a non-fatal warning in `warnings[]`; convert the texture to PNG (or supply an explicit `spriteId` baked via `ingest_external_image`) for headless DOM-free parity.
3. **Verify**: Call `list_models_3d` and `query_entities_in_box` (`{ "roomId": "sanctum_hall", "component": "mesh3d" }`).

---

### Recipe 3: ElevenLabs SFX / CDN `.opus` → `upsert_audio_cue` → Live Verified Audio Cues

1. **Generate or host audio externally**: Generate SFX via ElevenLabs SFX MCP or source CC0 clips from Freesound, transcode to `.opus` or `.mp3`, and upload to Cloudflare R2 / HTTPS CDN (or place under `./audio/`).
2. **Bind a base CDN URL and individual cues transactionally**:
```json
{
  "tool": "set_audio_manifest",
  "arguments": {
    "merge": true,
    "manifest": {
      "baseUrl": "https://cdn.example.com/pixer-packs/sanctum-v1/",
      "bgm": {
        "dungeon": "bgm/sanctum_loop.opus",
        "boss": "bgm/warden_theme.opus"
      }
    }
  }
}
```
```json
{
  "tool": "upsert_audio_cue",
  "arguments": {
    "channel": "sfx",
    "key": "ignite",
    "url": "sfx/brazier_ignite.opus"
  }
}
```
- **Allowed keys**:
  - `sfx` (`SoundPreset`): `jump`, `star`, `stomp`, `hurt`, `laser`, `key`, `win`, `bounce`, `explode`, `ignite`, `snap`, `charge`, `rail`
  - `bgm` (`BgmTheme`): `meadow`, `starlight`, `dungeon`, `boss`
  - `tactile` (`TactileSwitchProfile`): `face`, `dpad`, `bumper`, `system`, `ui`, `stick`
- **URL security rules**: Only `https://`, `http://`, `./...`, or `/...` (max `2048` chars; `javascript:`, `data:`, `file:`, `//`, and `..` are strictly rejected).
3. **Verify**: Call `get_audio_manifest` to confirm every bound cue resolves cleanly. In the Workstation UI, preview live via `EngineHost.previewAudioSfx('ignite')` / `EngineHost.previewAudioBgm('dungeon')` or the Audio Bank drawer.

---

### Recipe 4: Zero-to-Playable HD-2D Room Assembly + 3D BFS Oracle Verification

Combine external assets with Pixer's world-building commands and close the loop with all four verification gates:

1. **Scaffold multi-story room layout** (either via `import_external_map` from LDtk/Tiled JSON, or via atomic `dispatch_ecs_batch` using `ensure_world_map` + `stamp_room_ascii` + `fill_room_box_3d`):
```json
{
  "tool": "dispatch_ecs_batch",
  "arguments": {
    "label": "Build Sanctum Hall with upper walkway",
    "commands": [
      { "type": "ensure_world_map", "cols": 14, "rows": 10, "roomName": "Sanctum Hall" },
      {
        "type": "stamp_room_ascii",
        "roomId": "sanctum_hall",
        "roomName": "Sanctum Hall",
        "createIfMissing": true,
        "lines": [
          "##############",
          "#............#",
          "#..@......G..#",
          "#............#",
          "##############"
        ],
        "legend": {
          "#": { "wall": 2 },
          ".": { "ground": 1 },
          "@": { "ground": 1, "prefabId": "prefab_hero", "entityIdPrefix": "hero" },
          "G": { "ground": 1, "prefabId": "prefab_goal", "entityIdPrefix": "goal" }
        }
      },
      {
        "type": "set_room_voxel",
        "roomId": "sanctum_hall",
        "cell": { "col": 6, "row": 2, "zLevel": 0, "tileId": 2, "shape": "stair_e" }
      },
      {
        "type": "fill_room_box_3d",
        "roomId": "sanctum_hall",
        "c0": 7, "r0": 1, "z0": 1,
        "c1": 10, "r1": 3, "z1": 1,
        "tileId": 1,
        "shape": "cube"
      }
    ]
  }
}
```
2. **Ingest external 2D walls/actors/lights, 3D `.glb` landmarks, and `.opus` audio cues** using Recipes 1–3 (`ingest_external_image`, `ingest_external_glb`, `upsert_audio_cue`).
3. **Run the 4-Stage Closed-Loop Verification Gate**:
   - **Stage A — 3D Structural & Multi-Story BFS Proof**:
     Call `analyze_world_map_3d` (and `get_room_slice_ascii` for `zLevel: 0`, `1`, ...). Confirm zero soft-locks and all portals/upper decks/goals are reachable. If blocked, inspect unreachable coordinates and patch via `set_room_voxel` / `stamp_room_ascii` or roll back with `undo`.
   - **Stage B — Cinematography Aesthetic Audit** (if any `upsert_cutscene` shots exist):
     Call `critique_cutscene_aesthetics` (`{ "cutsceneId": "intro_reveal" }`). Verify zero wall occlusion, Rule-of-Thirds/Toric framing, 180-deg axis continuity, and 3-phase spring handback.
   - **Stage C — Deterministic 60Hz Headless Playtest**:
     Call `run_scripted_playtest` with timed input keypoints and assertions (`reach_entity`, `reach_rect`, `global_gte`, `score_gte`, `event_fired`, `no_nan_positions`):
     ```json
     {
       "tool": "run_scripted_playtest",
       "arguments": {
         "plan": {
           "maxFrames": 240,
           "keypoints": [
             { "fromFrame": 0, "toFrame": 160, "input": { "right": true }, "label": "Walk east to goal" }
           ],
           "assertions": [
             { "kind": "no_nan_positions" },
             { "kind": "reach_entity", "actorId": "hero_1", "targetId": "goal_1", "maxDistance": 48 }
           ]
         }
       }
     }
     ```
   - **Stage D — Live GPU Visual Inspection (Browser / DevTools Agent Bridge)**:
     When connected to the running Workstation 2.0 browser tab, capture the live WebGPU/WebGL2 viewport PNG and visually inspect lighting, silhouette contrast, and camera framing:
     ```js
     window.__PIXEL_ATELIER_AGENT__.workbench.setActiveRoom('sanctum_hall');
     window.__PIXEL_ATELIER_AGENT__.workbench.setViewMode('perspective');
     const dataUrl = window.__PIXEL_ATELIER_AGENT__.workbench.captureViewportPng();
     ```

## 4. Reference Documentation
- Full architecture, module ownership, and exact security bounds: `docs/AGENT_ASSET_FACTORY.md`
- Codebase zero-grep routing map: `docs/CODEBASE_MAP.md`
- Pure-core ECS authoring conventions: `.agents/skills/pixer-ecs-authoring/SKILL.md`
