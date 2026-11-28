import assert from 'node:assert/strict';
import test from 'node:test';
import { zlibSync } from 'fflate';
import { createAgentBridge } from '../../src/core/ai/AgentBridge.ts';
import { decodeBoundedBase64 } from '../../src/core/ai/PixerMcpAssetFactoryTools.ts';
import { PixerMcpSession, type McpToolDescriptor } from '../../src/core/ai/PixerMcpProtocol.ts';
import {
  ECS_AUDIO_BGM_KEYS,
  ECS_AUDIO_SFX_KEYS,
  ECS_AUDIO_TACTILE_KEYS,
} from '../../src/core/ecs/EcsAudioSchema.ts';
import { uint8ToBase64 } from '../../src/core/ecs/EcsCustomSpriteCompiler.ts';
import { EcsStudioSession } from '../../src/core/ecs/EcsStudioSession.ts';
import {
  buildSampleTexturedGlbCube,
  MAX_GLB_BYTES,
  parseGlbToModel3D,
} from '../../src/core/interop/GlbImporter.ts';
import {
  decodePngRgba,
  encodeRgbaToPng,
  isPngBytes,
  MAX_PNG_BYTES,
} from '../../src/core/interop/PngDecoder.ts';
import { CartridgeRunner } from '../../src/core/runtime/CartridgeRunner.ts';
import { registerBuiltinCartridges } from '../../src/game/BuiltinCartridges.ts';
import { OBSIDIAN_CITADEL_PROJECT } from '../../src/game/obsidianCitadel/ObsidianCitadelProject.ts';

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(typeStr: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.byteLength, false);
  for (let i = 0; i < 4; i++) out[4 + i] = typeStr.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.byteLength, crc32(out, 4, 8 + data.byteLength), false);
  return out;
}

function assemblePng(chunks: readonly Uint8Array[]): Uint8Array {
  const total = 8 + chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  out.set(PNG_SIG, 0);
  let off = 8;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function buildAllFiveFiltersRgbaPng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4;
  const bpp = 4;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const filter = y % 5; // Exercises 0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth
    const dst = y * (1 + stride);
    raw[dst] = filter;
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const cur = rgba[rowStart + x];
      const left = x >= bpp ? rgba[rowStart + x - bpp] : 0;
      const up = y > 0 ? rgba[prevStart + x] : 0;
      const upLeft = y > 0 && x >= bpp ? rgba[prevStart + x - bpp] : 0;
      let enc = cur;
      if (filter === 1) enc = (cur - left) & 0xff;
      else if (filter === 2) enc = (cur - up) & 0xff;
      else if (filter === 3) enc = (cur - ((left + up) >>> 1)) & 0xff;
      else if (filter === 4) enc = (cur - paeth(left, up, upLeft)) & 0xff;
      raw[dst + 1 + x] = enc;
    }
  }
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, width, false);
  idv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return assemblePng([
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlibSync(raw, { level: 6 })),
    makeChunk('IEND', new Uint8Array(0)),
  ]);
}

function buildIndexedTrnsPng(): Uint8Array {
  // 4x1 indexed PNG with 3 palette entries and 2 tRNS alpha values (index 2 defaults to 255)
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, 4, false);
  idv.setUint32(4, 1, false);
  ihdr[8] = 8;
  ihdr[9] = 3; // Indexed
  const plte = new Uint8Array([
    10, 20, 30,
    240, 120, 40,
    80, 200, 255,
  ]);
  const trns = new Uint8Array([0, 128]);
  const raw = new Uint8Array([0, 0, 1, 2, 1]);
  return assemblePng([
    makeChunk('IHDR', ihdr),
    makeChunk('PLTE', plte),
    makeChunk('tRNS', trns),
    makeChunk('IDAT', zlibSync(raw, { level: 6 })),
    makeChunk('IEND', new Uint8Array(0)),
  ]);
}

function makeSpriteSheetPngB64(cols: number, rows: number, cellW: number, cellH: number): string {
  const w = cols * cellW;
  const h = rows * cellH;
  const rgba = new Uint8Array(w * h * 4);
  // Fill contrasting magenta background so stripEdgeBackground strips it cleanly
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = 0;
    rgba[i * 4 + 2] = 255;
    rgba[i * 4 + 3] = 255;
  }
  const palette: Array<[number, number, number]> = [
    [220, 80, 60],
    [240, 180, 70],
    [70, 200, 230],
    [180, 120, 240],
  ];
  let frame = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const [cr, cg, cb] = palette[frame % palette.length];
      for (let y = 2; y < cellH - 2; y++) {
        for (let x = 2; x < cellW - 2; x++) {
          const px = c * cellW + x;
          const py = r * cellH + y;
          const off = (py * w + px) * 4;
          rgba[off] = cr;
          rgba[off + 1] = cg;
          rgba[off + 2] = cb;
          rgba[off + 3] = 255;
        }
      }
      frame++;
    }
  }
  return uint8ToBase64(encodeRgbaToPng(rgba, w, h));
}

function makeGlowingPropPngB64(): string {
  const w = 16;
  const h = 16;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      const inBody = x >= 4 && x <= 11 && y >= 3 && y <= 13;
      const inFlame = x >= 6 && x <= 9 && y >= 5 && y <= 9;
      if (inFlame) {
        rgba[off] = 255; rgba[off + 1] = 230; rgba[off + 2] = 90; rgba[off + 3] = 255;
      } else if (inBody) {
        rgba[off] = 60; rgba[off + 1] = 52; rgba[off + 2] = 74; rgba[off + 3] = 255;
      } else {
        rgba[off] = 20; rgba[off + 1] = 18; rgba[off + 2] = 30; rgba[off + 3] = 255;
      }
    }
  }
  return uint8ToBase64(encodeRgbaToPng(rgba, w, h));
}

test('PngDecoder supports RGBA round-trip, all 5 scanline filters, indexed PLTE+tRNS, and rejects bad signature & zlib bombs', () => {
  const w = 8;
  const h = 5;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      rgba[off] = (x * 31 + y * 17) & 0xff;
      rgba[off + 1] = (x * 13 + y * 53) & 0xff;
      rgba[off + 2] = (x * 47 + y * 29) & 0xff;
      rgba[off + 3] = y === 0 && x === 0 ? 0 : 255;
    }
  }

  const encoded = encodeRgbaToPng(rgba, w, h);
  assert.equal(isPngBytes(encoded), true);
  const decoded = decodePngRgba(encoded);
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.deepEqual(decoded.rgba, rgba);

  // All 5 PNG scanline filters (None, Sub, Up, Average, Paeth)
  const allFiltersPng = buildAllFiveFiltersRgbaPng(rgba, w, h);
  const decodedFilters = decodePngRgba(allFiltersPng);
  assert.deepEqual(decodedFilters.rgba, rgba, 'All 5 PNG scanline filters must decode identically');

  // Indexed palette (colorType=3) + tRNS transparency chunk
  const indexedPng = buildIndexedTrnsPng();
  const decodedIdx = decodePngRgba(indexedPng);
  assert.equal(decodedIdx.width, 4);
  assert.equal(decodedIdx.height, 1);
  assert.deepEqual(
    Array.from(decodedIdx.rgba),
    [
      10, 20, 30, 0,
      240, 120, 40, 128,
      80, 200, 255, 255,
      240, 120, 40, 128,
    ],
  );

  // Bad signature rejection
  const badSig = new Uint8Array(encoded);
  badSig[0] = 0x00;
  assert.equal(isPngBytes(badSig), false);
  assert.throws(() => decodePngRgba(badSig), /signature/i);

  // Zlib bomb rejection: claim 2x2 RGBA (expected 18 raw bytes) but IDAT inflates to 65,536 bytes
  const ihdrBomb = new Uint8Array(13);
  const bdv = new DataView(ihdrBomb.buffer);
  bdv.setUint32(0, 2, false);
  bdv.setUint32(4, 2, false);
  ihdrBomb[8] = 8;
  ihdrBomb[9] = 6;
  const bombPng = assemblePng([
    makeChunk('IHDR', ihdrBomb),
    makeChunk('IDAT', zlibSync(new Uint8Array(65536), { level: 9 })),
    makeChunk('IEND', new Uint8Array(0)),
  ]);
  assert.throws(() => decodePngRgba(bombPng), /exceeds expected limit/i);
});

test('GlbImporter buildSampleTexturedGlbCube extracts embedded PNG sprite & PBR material params', () => {
  const glbBytes = buildSampleTexturedGlbCube();
  const res = parseGlbToModel3D(glbBytes, {
    modelId: 'brick_monolith',
    name: 'Brick Monolith',
    targetHeightPx: 48,
  });

  assert.equal(res.stats.hasEmbeddedTexture, true);
  assert.ok(res.extractedSprite, 'Expected extractedSprite from embedded PNG texture');
  assert.equal(res.extractedSprite.id, 'glb_tex_brick_monolith');
  assert.equal(res.extractedSprite.kind, 'rgba_b64');
  assert.equal(res.extractedSprite.width, 16);
  assert.equal(res.extractedSprite.height, 16);
  assert.equal(res.model.rawMesh?.spriteId, res.extractedSprite.id);
  assert.equal(res.model.rawMesh?.roughness, 0.45);
  assert.equal(res.model.rawMesh?.metallic, 0.15);
});

test('MCP ingest_external_glb with spawnEntity commits model + extracted sprite + 3D entity in 1 atomic Undo step', () => {
  const mcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT);
  const glbB64 = uint8ToBase64(buildSampleTexturedGlbCube());
  const revBefore = mcp.session.getRevision();

  const res = mcp.invokeTool('ingest_external_glb', {
    glbBase64: glbB64,
    modelId: 'obelisk_monolith',
    name: 'Runed Obsidian Obelisk',
    targetHeightPx: 96,
    spawnEntity: {
      entityId: 'landmark_obelisk_01',
      roomId: 'courtyard',
      x: 288,
      y: 160,
      z: 12,
      yaw: 15,
      tag: 'prop',
    },
  });

  assert.equal(res.isError, false, JSON.stringify(res.structuredContent));
  const data = res.structuredContent as {
    ok: boolean;
    revision: number;
    modelId: string;
    extractedSpriteId: string;
    spawnedEntityId: string;
    stats: { hasEmbeddedTexture: boolean; triangleCount: number };
  };
  assert.equal(data.ok, true);
  assert.equal(data.revision, revBefore + 1);
  assert.equal(data.modelId, 'obelisk_monolith');
  assert.equal(data.extractedSpriteId, 'glb_tex_obelisk_monolith');
  assert.equal(data.spawnedEntityId, 'landmark_obelisk_01');
  assert.equal(data.stats.hasEmbeddedTexture, true);

  const projAfter = mcp.session.getProject();
  assert.ok(projAfter.models3d?.['obelisk_monolith']);
  assert.ok(projAfter.customSprites?.['glb_tex_obelisk_monolith']);
  const spawned = projAfter.entities.find((e) => e.id === 'landmark_obelisk_01');
  assert.ok(spawned);
  assert.equal(spawned.roomId, 'courtyard');
  assert.equal(spawned.components.spatial3d?.z, 12);
  assert.equal(spawned.components.spatial3d?.yaw, 15);
  assert.equal(spawned.components.mesh3d?.modelId, 'obelisk_monolith');

  // 1 atomic Undo reverts model + extracted sprite + spawned entity together
  const undoRes = mcp.invokeTool('undo');
  assert.equal(undoRes.isError, false);
  const projUndone = mcp.session.getProject();
  assert.equal(projUndone.models3d?.['obelisk_monolith'], undefined);
  assert.equal(projUndone.customSprites?.['glb_tex_obelisk_monolith'], undefined);
  assert.equal(projUndone.entities.find((e) => e.id === 'landmark_obelisk_01'), undefined);

  // 1 Redo restores all three cleanly
  const redoRes = mcp.invokeTool('redo');
  assert.equal(redoRes.isError, false);
  assert.ok(mcp.session.getProject().models3d?.['obelisk_monolith']);
  assert.ok(mcp.session.getProject().customSprites?.['glb_tex_obelisk_monolith']);
  assert.ok(mcp.session.getProject().entities.find((e) => e.id === 'landmark_obelisk_01'));
});

test('MCP ingest_external_image supports sprite (4x1 sheet -> animation + prefab), wall_pair (tileDef), prop_emissive (light), and tileset', () => {
  const mcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT);

  // 1. Sprite 4x1 sheet matching SKILL.md Recipe 1
  const sheetB64 = makeSpriteSheetPngB64(4, 1, 16, 16);
  const spriteRes = mcp.invokeTool('ingest_external_image', {
    id: 'npc_lantern_keeper',
    name: 'Lantern Keeper',
    pngBase64: sheetB64,
    profile: 'sprite',
    paletteId: 'obsidian_dungeon',
    targetWidth: 48,
    targetHeight: 64,
    sheetCols: 4,
    sheetRows: 1,
    registerPrefab: true,
    prefabCategory: 'actor',
  });
  assert.equal(spriteRes.isError, false, JSON.stringify(spriteRes.structuredContent));
  const sData = spriteRes.structuredContent as {
    createdSpriteIds: string[];
    animationIds: string[];
    prefabId: string;
  };
  assert.deepEqual(sData.createdSpriteIds, [
    'npc_lantern_keeper_f0',
    'npc_lantern_keeper_f1',
    'npc_lantern_keeper_f2',
    'npc_lantern_keeper_f3',
  ]);
  assert.deepEqual(sData.animationIds, ['anim_npc_lantern_keeper']);
  assert.equal(sData.prefabId, 'prefab_npc_lantern_keeper');

  const proj1 = mcp.session.getProject();
  assert.ok(proj1.prefabs['prefab_npc_lantern_keeper']);
  assert.equal(proj1.prefabs['prefab_npc_lantern_keeper'].components.animatorId, 'anim_npc_lantern_keeper');
  assert.ok(proj1.animations.some((a) => a.id === 'anim_npc_lantern_keeper'));

  // 1 atomic Undo reverts all 4 sprites + animation + prefab
  assert.equal(mcp.invokeTool('undo').isError, false);
  const proj1Undone = mcp.session.getProject();
  assert.equal(proj1Undone.prefabs['prefab_npc_lantern_keeper'], undefined);
  assert.equal(proj1Undone.customSprites?.['npc_lantern_keeper_f0'], undefined);
  assert.equal(proj1Undone.animations.some((a) => a.id === 'anim_npc_lantern_keeper'), false);

  // 2. wall_pair -> 2 sprites + extruded solid wall tileDef
  const wallB64 = makeSpriteSheetPngB64(1, 1, 16, 16);
  const wallRes = mcp.invokeTool('ingest_external_image', {
    id: 'obsidian_brick_wall',
    name: 'Obsidian Brick Wall',
    pngBase64: wallB64,
    profile: 'wall_pair',
    paletteId: 'obsidian_dungeon',
  });
  assert.equal(wallRes.isError, false, JSON.stringify(wallRes.structuredContent));
  const wData = wallRes.structuredContent as { createdSpriteIds: string[]; tileId: number };
  assert.deepEqual(wData.createdSpriteIds, ['obsidian_brick_wall_top', 'obsidian_brick_wall_side']);
  assert.equal(typeof wData.tileId, 'number');
  const wallTile = mcp.session.getProject().worldMap?.tileDefs?.find((t) => t.id === wData.tileId);
  assert.ok(wallTile);
  assert.equal(wallTile.layer, 'wall');
  assert.equal(wallTile.solid, true);
  assert.equal(wallTile.extrudeH, 28);
  assert.equal(wallTile.sideSprite, 'obsidian_brick_wall_side');

  // 3. prop_emissive -> prefab with dynamic light + emissive
  const propRes = mcp.invokeTool('ingest_external_image', {
    id: 'glowing_lantern',
    name: 'Glowing Lantern',
    pngBase64: makeGlowingPropPngB64(),
    profile: 'prop_emissive',
  });
  assert.equal(propRes.isError, false, JSON.stringify(propRes.structuredContent));
  const pData = propRes.structuredContent as { prefabId: string };
  const lanternPrefab = mcp.session.getProject().prefabs[pData.prefabId];
  assert.ok(lanternPrefab);
  assert.ok(lanternPrefab.components.light, 'prop_emissive must attach dynamic light component');
  assert.ok((lanternPrefab.components.sprite?.emissive ?? 0) > 0, 'prop_emissive must attach emissive intensity');

  // 4. tileset 2x1 -> 2 sprites + 2 tileDefs, no walk animation
  const tsRes = mcp.invokeTool('ingest_external_image', {
    id: 'crypt_floor_set',
    name: 'Crypt Floor',
    pngBase64: makeSpriteSheetPngB64(2, 1, 16, 16),
    profile: 'tileset',
    sheetCols: 2,
    sheetRows: 1,
    tileLayer: 'ground',
  });
  assert.equal(tsRes.isError, false, JSON.stringify(tsRes.structuredContent));
  const tsData = tsRes.structuredContent as { createdSpriteIds: string[]; tileIds: number[]; animationIds?: string[] };
  assert.equal(tsData.createdSpriteIds.length, 2);
  assert.equal(tsData.tileIds.length, 2);
  assert.equal(tsData.animationIds, undefined);
});

test('Oversize base64 payloads are rejected BEFORE decoding for both PNG and GLB ingest', () => {
  const mcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT);

  // Small unit bound check on decodeBoundedBase64
  const overSmall = decodeBoundedBase64('A'.repeat(24), 12, 'Test');
  assert.equal(overSmall.ok, false);
  const badChars = decodeBoundedBase64('!!!not-base64!!!', 64, 'Test');
  assert.equal(badChars.ok, false);

  // Oversize PNG base64 (> MAX_PNG_BYTES)
  const oversizePngChars = Math.ceil((MAX_PNG_BYTES + 64) / 3) * 4;
  const overPng = mcp.invokeTool('ingest_external_image', {
    pngBase64: 'A'.repeat(oversizePngChars),
  });
  assert.equal(overPng.isError, true);
  assert.match(String((overPng.structuredContent as { error: string }).error), /maximum size/i);

  // Oversize GLB base64 (> MAX_GLB_BYTES)
  const oversizeGlbChars = Math.ceil((MAX_GLB_BYTES + 64) / 3) * 4;
  const overGlb = mcp.invokeTool('ingest_external_glb', {
    glbBase64: 'A'.repeat(oversizeGlbChars),
  });
  assert.equal(overGlb.isError, true);
  assert.match(String((overGlb.structuredContent as { error: string }).error), /maximum size/i);
});

test('MCP audio tools validate safe URLs, support merge/upsert/remove/get, and maintain Undo/Redo parity', () => {
  const mcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT);

  // Unsafe URLs must be rejected
  for (const unsafeUrl of [
    'javascript:alert(1)',
    'data:audio/mpeg;base64,AAAA',
    '../etc/passwd.opus',
    '//evil.example/a.opus',
    'file:///C:/audio.mp3',
  ]) {
    const bad = mcp.invokeTool('upsert_audio_cue', {
      channel: 'sfx',
      key: 'ignite',
      url: unsafeUrl,
    });
    assert.equal(bad.isError, true, `Expected rejection for unsafe URL: ${unsafeUrl}`);
  }

  // Invalid channel or key rejected
  assert.equal(
    mcp.invokeTool('upsert_audio_cue', { channel: 'sfx', key: 'nonexistent_key', url: 'https://cdn.example.com/a.opus' }).isError,
    true,
  );

  // set_audio_manifest + merge
  const setRes = mcp.invokeTool('set_audio_manifest', {
    merge: false,
    manifest: {
      baseUrl: 'https://cdn.example.com/pixer-packs/sanctum-v1/',
      bgm: { dungeon: 'bgm/sanctum_loop.opus' },
    },
  });
  assert.equal(setRes.isError, false, JSON.stringify(setRes.structuredContent));

  const mergeRes = mcp.invokeTool('set_audio_manifest', {
    merge: true,
    manifest: {
      bgm: { boss: 'bgm/warden_theme.opus' },
    },
  });
  assert.equal(mergeRes.isError, false);

  // upsert_audio_cue relative to baseUrl
  const upRes = mcp.invokeTool('upsert_audio_cue', {
    channel: 'sfx',
    key: 'ignite',
    url: 'sfx/brazier_ignite.opus',
  });
  assert.equal(upRes.isError, false);

  // get_audio_manifest returns active manifest + allowed keys
  const getRes = mcp.invokeTool('get_audio_manifest');
  assert.equal(getRes.isError, false);
  const gData = getRes.structuredContent as {
    manifest: { baseUrl?: string; bgm?: Record<string, string>; sfx?: Record<string, string> };
    allowedKeys: { sfx: string[]; bgm: string[]; tactile: string[] };
  };
  assert.equal(gData.manifest.baseUrl, 'https://cdn.example.com/pixer-packs/sanctum-v1/');
  assert.equal(gData.manifest.bgm?.dungeon, 'bgm/sanctum_loop.opus');
  assert.equal(gData.manifest.bgm?.boss, 'bgm/warden_theme.opus');
  assert.equal(gData.manifest.sfx?.ignite, 'sfx/brazier_ignite.opus');
  assert.deepEqual(gData.allowedKeys.sfx, [...ECS_AUDIO_SFX_KEYS]);
  assert.deepEqual(gData.allowedKeys.bgm, [...ECS_AUDIO_BGM_KEYS]);
  assert.deepEqual(gData.allowedKeys.tactile, [...ECS_AUDIO_TACTILE_KEYS]);

  // remove_audio_cue + undo/redo parity
  const remRes = mcp.invokeTool('remove_audio_cue', { channel: 'sfx', key: 'ignite' });
  assert.equal(remRes.isError, false);
  assert.equal(mcp.session.getAudioManifest()?.sfx?.ignite, undefined);

  assert.equal(mcp.invokeTool('undo').isError, false);
  assert.equal(mcp.session.getAudioManifest()?.sfx?.ignite, 'sfx/brazier_ignite.opus');

  assert.equal(mcp.invokeTool('redo').isError, false);
  assert.equal(mcp.session.getAudioManifest()?.sfx?.ignite, undefined);
});

test('MCP tools/list exposes canonical 16 MCP 2.0 tools (incl. Asset Factory & audit) and AgentBridge provides full ingest & audio parity', () => {
  const mcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT);
  const listResp = mcp.handleRequest({ jsonrpc: '2.0', id: 42, method: 'tools/list' });
  assert.ok(listResp && !listResp.error);
  const tools = (listResp.result as { tools: McpToolDescriptor[] }).tools;
  assert.equal(tools.length, 16, `Expected exactly 16 canonical MCP 2.0 tools, got ${tools.length}`);
  const names = new Set(tools.map((t) => t.name));

  for (const requiredTool of [
    'ingest_image',
    'ingest_glb',
    'import_map',
    'manage_audio_manifest',
    'manage_asset_pack',
    'audit_assets',
  ]) {
    assert.ok(names.has(requiredTool), `tools/list must include ${requiredTool}`);
  }
  for (const t of tools) {
    assert.ok(t.annotations && typeof t.annotations.readOnlyHint === 'boolean', `Tool ${t.name} must declare annotations`);
    assert.ok(t.outputSchema && t.outputSchema.type === 'object', `Tool ${t.name} must declare outputSchema`);
  }

  // AgentBridge parity check
  registerBuiltinCartridges();
  const session = new EcsStudioSession(OBSIDIAN_CITADEL_PROJECT);
  const runner = new CartridgeRunner('obsidian-citadel');
  let syncedCount = 0;
  const agent = createAgentBridge(runner, undefined, {
    ecsSession: session,
    onSyncProjectSprites: () => {
      syncedCount++;
    },
  });

  const imgRes = agent.ecs.ingestExternalImage({
    id: 'bridge_hero',
    name: 'Bridge Hero',
    pngBase64: makeSpriteSheetPngB64(2, 1, 16, 16),
    profile: 'sprite',
    sheetCols: 2,
    sheetRows: 1,
    registerPrefab: true,
  });
  assert.equal(imgRes.ok, true, imgRes.errors.join('; '));
  assert.equal(imgRes.prefabId, 'prefab_bridge_hero');
  assert.equal(imgRes.createdSpriteIds?.length, 2);

  const glbRes = agent.ecs.ingestExternalGlb({
    glbBase64: uint8ToBase64(buildSampleTexturedGlbCube()),
    modelId: 'bridge_cube',
    name: 'Bridge Cube',
    targetHeightPx: 40,
    spawnEntity: { entityId: 'bridge_cube_ent', roomId: 'courtyard', x: 120, y: 120, z: 0, yaw: 45 },
  });
  assert.equal(glbRes.ok, true, glbRes.errors.join('; '));
  assert.equal(glbRes.modelId, 'bridge_cube');
  assert.equal(glbRes.extractedSpriteId, 'glb_tex_bridge_cube');
  assert.equal(glbRes.spawnedEntityId, 'bridge_cube_ent');
  assert.equal(syncedCount, 2, 'AgentBridge ingest must invoke onSyncProjectSprites');

  const audioRes = agent.ecs.upsertAudioCue('sfx', 'jump', 'https://cdn.example.com/sfx/jump.opus');
  assert.equal(audioRes.ok, true, audioRes.errors.join('; '));
  assert.equal(agent.ecs.getAudioManifest()?.sfx?.jump, 'https://cdn.example.com/sfx/jump.opus');
});
