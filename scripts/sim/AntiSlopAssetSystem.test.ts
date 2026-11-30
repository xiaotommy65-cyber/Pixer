import assert from 'node:assert/strict';
import test from 'node:test';
import { PixerMcpSession, type McpContentBlock, type McpToolDescriptor } from '../../src/core/ai/PixerMcpProtocol.ts';
import {
  checkAssetOriginPolicy,
  stripAssetSpecPrompts,
  type EcsAssetSpecDef,
} from '../../src/core/ecs/EcsAssetSpec.ts';
import {
  base64ToUint8,
  decodeZlibB64ToRgba,
  uint8ToBase64,
} from '../../src/core/ecs/EcsCustomSpriteCompiler.ts';
import { EcsStudioSession } from '../../src/core/ecs/EcsStudioSession.ts';
import { auditSpriteImageQuality } from '../../src/core/interop/AssetQualityOracle.ts';
import { gradeRgbaSoftOklab, sliceHumanSpritesheet } from '../../src/core/interop/HumanPackImporter.ts';
import { PIXEL_FORGE_PALETTES } from '../../src/core/interop/PixelForgeQuantizer.ts';
import { decodePngRgba, encodeRgbaToPng } from '../../src/core/interop/PngDecoder.ts';
import { OBSIDIAN_CITADEL_PROJECT } from '../../src/game/obsidianCitadel/ObsidianCitadelProject.ts';
import { SUNBREEZE_HAMLET_PROJECT } from '../../src/game/sunbreezeHamlet/SunbreezeHamletProject.ts';
import { EcsCartridgeRuntime } from '../../src/core/ecs/EcsCartridgeRuntime.ts';
import { validateEcsProjectV2 } from '../../src/core/ecs/EcsProjectSchema.ts';
import { analyzeWorldMapReachability, analyzeWorldMap3DReachability } from '../../src/core/ai/EcsSpatialOracle.ts';
import { createEmptyInputState, DEFAULT_RUNTIME_PARAMS } from '../../src/core/types/WorldTypes.ts';

function encodePngB64(rgba: Uint8Array, w: number, h: number): string {
  return uint8ToBase64(encodeRgbaToPng(rgba, w, h));
}

function makeOpaqueBoxRgba(w: number, h: number, r = 180, g = 90, b = 220): Uint8Array {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

function makeCenteredTransparentSpriteRgba(w: number, h: number, margin = 3): Uint8Array {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = margin; y < h - margin; y++) {
    for (let x = margin; x < w - margin; x++) {
      const off = (y * w + x) * 4;
      rgba[off] = 230;
      rgba[off + 1] = 173;
      rgba[off + 2] = 69;
      rgba[off + 3] = 255;
    }
  }
  return rgba;
}

function makeEdgeClippedSpriteRgba(w: number, h: number): Uint8Array {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const onBorder = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      const inCenter = x >= 4 && x < w - 4 && y >= 4 && y < h - 4;
      if (onBorder || inCenter) {
        const off = (y * w + x) * 4;
        rgba[off] = 120;
        rgba[off + 1] = 200;
        rgba[off + 2] = 240;
        rgba[off + 3] = 255;
      }
    }
  }
  return rgba;
}

function makeJitterSheetRgba(cols: number, frameW: number, frameH: number): Uint8Array {
  const w = cols * frameW;
  const rgba = new Uint8Array(w * frameH * 4);
  for (let c = 0; c < cols; c++) {
    const startX = c % 2 === 0 ? 1 : frameW - 6;
    for (let y = 3; y < frameH - 3; y++) {
      for (let x = startX; x < startX + 5; x++) {
        const off = (y * w + c * frameW + x) * 4;
        rgba[off] = 220;
        rgba[off + 1] = 90;
        rgba[off + 2] = 80;
        rgba[off + 3] = 255;
      }
    }
  }
  return rgba;
}

function makeHumanSheetRgba(tileW: number, tileH: number): { rgba: Uint8Array; width: number; height: number } {
  // 2x2 grid: cell 0 = floor (opaque patterned), cell 1 = wall_top (stone), cell 2 = glowing lantern, cell 3 = empty
  const width = tileW * 2;
  const height = tileH * 2;
  const rgba = new Uint8Array(width * height * 4);

  const paintCell = (col: number, row: number, fn: (lx: number, ly: number) => [number, number, number, number]) => {
    const ox = col * tileW;
    const oy = row * tileH;
    for (let ly = 0; ly < tileH; ly++) {
      for (let lx = 0; lx < tileW; lx++) {
        const [r, g, b, a] = fn(lx, ly);
        const off = ((oy + ly) * width + (ox + lx)) * 4;
        rgba[off] = r;
        rgba[off + 1] = g;
        rgba[off + 2] = b;
        rgba[off + 3] = a;
      }
    }
  };

  paintCell(0, 0, (x, y) => ((x + y) % 4 === 0 ? [92, 108, 134, 255] : [45, 52, 74, 255]));
  paintCell(1, 0, (_x, y) => (y < 3 ? [185, 196, 214, 255] : [72, 82, 110, 255]));
  paintCell(0, 1, (x, y) => {
    if (x >= 5 && x <= 10 && y >= 4 && y <= 11) return [255, 232, 110, 255];
    if (x >= 3 && x <= 12 && y >= 2 && y <= 13) return [70, 56, 82, 200];
    return [0, 0, 0, 0];
  });
  return { rgba, width, height };
}

test('Anti-Slop origin policy blocks ai_static on tilesets, walls, floors, and multi-frame sheets, while permitting single-frame portraits & backdrops', () => {
  assert.equal(checkAssetOriginPolicy({ origin: 'ai_static', role: 'floor' }).ok, false);
  assert.equal(checkAssetOriginPolicy({ origin: 'ai_static', role: 'wall_top' }).ok, false);
  assert.equal(checkAssetOriginPolicy({ origin: 'ai_static', role: 'wall_side' }).ok, false);
  assert.equal(checkAssetOriginPolicy({ origin: 'ai_static', role: 'hero_walk' }).ok, false);
  assert.equal(checkAssetOriginPolicy({ origin: 'ai_static', profile: 'wall_pair' }).ok, false);
  assert.equal(checkAssetOriginPolicy({ origin: 'ai_static', profile: 'tileset' }).ok, false);
  assert.equal(checkAssetOriginPolicy({ origin: 'ai_static', role: 'enemy', frameCount: 4 }).ok, false);

  assert.equal(checkAssetOriginPolicy({ origin: 'ai_static', role: 'portrait', frameCount: 1 }).ok, true);
  assert.equal(checkAssetOriginPolicy({ origin: 'ai_static', role: 'backdrop', frameCount: 1 }).ok, true);
  assert.equal(checkAssetOriginPolicy({ origin: 'human_cc0', role: 'floor', profile: 'tileset', frameCount: 8 }).ok, true);
  assert.equal(checkAssetOriginPolicy({ origin: 'human_custom', role: 'hero_walk', frameCount: 4 }).ok, true);

  // Enforce via MCP ingest_image before mutating
  const mcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT);
  const rev0 = mcp.session.getRevision();
  const spritePng = encodePngB64(makeCenteredTransparentSpriteRgba(16, 16), 16, 16);

  for (const badArgs of [
    { id: 'bad_floor', pngBase64: spritePng, origin: 'ai_static', role: 'floor', profile: 'tileset' },
    { id: 'bad_wall', pngBase64: spritePng, origin: 'ai_static', profile: 'wall_pair' },
    { id: 'bad_sheet', pngBase64: encodePngB64(makeJitterSheetRgba(4, 16, 16), 64, 16), origin: 'ai_static', profile: 'sprite', sheetCols: 4, sheetRows: 1 },
  ]) {
    const res = mcp.invokeTool('ingest_image', badArgs);
    assert.equal(res.isError, true, `Expected Anti-Slop rejection for ${badArgs.id}`);
    assert.equal(mcp.session.getRevision(), rev0, 'Rejected ingest must leave revision unchanged');
  }

  // Single-frame portrait with ai_static is allowed and stamps origin & role
  const okPortrait = mcp.invokeTool('ingest_image', {
    id: 'queen_portrait',
    name: 'Queen Portrait',
    pngBase64: encodePngB64(makeOpaqueBoxRgba(16, 16, 180, 120, 150), 16, 16),
    origin: 'ai_static',
    role: 'portrait',
    profile: 'portrait',
    tags: ['npc', 'dialogue'],
  });
  assert.equal(okPortrait.isError, false, JSON.stringify(okPortrait.structuredContent));
  const savedPortrait = mcp.session.getProject().customSprites?.['queen_portrait'];
  assert.ok(savedPortrait);
  assert.equal(savedPortrait.origin, 'ai_static');
  assert.equal(savedPortrait.role, 'portrait');
  assert.deepEqual(savedPortrait.tags, ['npc', 'dialogue']);
});

test('AssetSpec commands (set_asset_spec, upsert_asset_slot, generate_greybox_placeholders), Undo/Redo, audit_assets gaps, and stripAssetSpecPrompts', () => {
  const session = new EcsStudioSession(OBSIDIAN_CITADEL_PROJECT);
  const mcp = new PixerMcpSession(session);

  const spec: EcsAssetSpecDef = {
    theme: 'obsidian_crypt',
    paletteId: 'obsidian_dungeon',
    perspectiveHint: '3/4 top-down HD-2D',
    lightDirection: 'top-left warm torchlight',
    tileSize: 32,
    heroSize: [32, 32],
    slots: {
      crypt_floor: {
        id: 'crypt_floor',
        role: 'floor',
        targetWidth: 32,
        targetHeight: 32,
        expectedOrigin: 'human_cc0',
        status: 'placeholder',
        promptHint: 'Cracked obsidian dungeon cobble floor',
        notes: 'Internal author note to strip',
      },
      hero_main: {
        id: 'hero_main',
        role: 'hero_idle',
        targetWidth: 32,
        targetHeight: 32,
        expectedOrigin: 'human_custom',
        status: 'placeholder',
        promptHint: 'Cloaked lantern bearer hero idle',
      },
      boss_portrait: {
        id: 'boss_portrait',
        role: 'portrait',
        targetWidth: 64,
        targetHeight: 64,
        expectedOrigin: 'ai_static',
        status: 'placeholder',
        notes: 'Use high-contrast rim light',
      },
      hit_sfx: {
        id: 'hit_sfx',
        role: 'sfx',
        status: 'placeholder',
      },
    },
  };

  const setRes = session.dispatch({ type: 'set_asset_spec', spec });
  assert.equal(setRes.ok, true, setRes.errors.join('; '));

  // Upsert valid slot
  const upRes = session.dispatch({
    type: 'upsert_asset_slot',
    slot: {
      id: 'torch_prop',
      role: 'light_prop',
      targetWidth: 16,
      targetHeight: 16,
      expectedOrigin: 'human_cc0',
      status: 'placeholder',
    },
  });
  assert.equal(upRes.ok, true, upRes.errors.join('; '));

  // Policy violation inside upsert_asset_slot must fail
  const badSlotRes = session.dispatch({
    type: 'upsert_asset_slot',
    slot: {
      id: 'bad_floor_slot',
      role: 'floor',
      expectedOrigin: 'ai_static',
      status: 'placeholder',
    },
  });
  assert.equal(badSlotRes.ok, false);

  // Generate greybox placeholders for sprite-bearing slots (4 sprite slots; sfx skipped)
  const gbRes = session.dispatch({ type: 'generate_greybox_placeholders' });
  assert.equal(gbRes.ok, true, gbRes.errors.join('; '));
  const projAfterGb = session.getProject();
  assert.ok(projAfterGb.customSprites?.['gb_crypt_floor']);
  assert.ok(projAfterGb.customSprites?.['gb_hero_main']);
  assert.ok(projAfterGb.customSprites?.['gb_boss_portrait']);
  assert.ok(projAfterGb.customSprites?.['gb_torch_prop']);
  assert.equal(projAfterGb.customSprites?.['gb_hit_sfx'], undefined);
  assert.equal(projAfterGb.assetSpec?.slots['hero_main']?.linkedSpriteId, 'gb_hero_main');
  assert.equal(projAfterGb.assetSpec?.slots['hero_main']?.actualOrigin, 'procedural');

  // audit_assets reports assetSpecGaps accurately
  const audit1 = mcp.invokeTool('audit_assets', {});
  assert.equal(audit1.isError, false);
  const gaps = (audit1.structuredContent as {
    assetSpecGaps: {
      hasSpec: boolean;
      theme?: string;
      paletteId?: string;
      totalSlots: number;
      verifiedSlots: number;
      placeholderSlots: Array<{ id: string; role: string; suggestedPrompt: string }>;
      originBreakdown: Record<string, number>;
    };
  }).assetSpecGaps;
  assert.equal(gaps.hasSpec, true);
  assert.equal(gaps.theme, 'obsidian_crypt');
  assert.equal(gaps.paletteId, 'obsidian_dungeon');
  assert.equal(gaps.totalSlots, 5);
  assert.equal(gaps.verifiedSlots, 0);
  assert.equal(gaps.placeholderSlots.length, 5);
  assert.equal(gaps.originBreakdown['procedural'], 4);
  assert.equal(gaps.originBreakdown['unassigned'], 1);
  assert.ok(gaps.placeholderSlots.find((s) => s.id === 'crypt_floor')?.suggestedPrompt.includes('obsidian'));

  // stripAssetSpecPrompts removes promptHint & notes without mutating source
  const stripped = stripAssetSpecPrompts(projAfterGb);
  assert.equal(stripped.assetSpec?.slots['crypt_floor']?.promptHint, undefined);
  assert.equal(stripped.assetSpec?.slots['crypt_floor']?.notes, undefined);
  assert.equal(stripped.assetSpec?.slots['boss_portrait']?.notes, undefined);
  assert.equal(projAfterGb.assetSpec?.slots['crypt_floor']?.promptHint, 'Cracked obsidian dungeon cobble floor');

  // Undo & Redo parity for generate_greybox_placeholders
  assert.equal(session.undo().ok, true);
  assert.equal(session.getProject().customSprites?.['gb_hero_main'], undefined);
  assert.equal(session.getProject().assetSpec?.slots['hero_main']?.linkedSpriteId, undefined);
  assert.equal(session.redo().ok, true);
  assert.ok(session.getProject().customSprites?.['gb_hero_main']);
});

test('AssetQualityOracle catches opaque box, empty frame, edge clipping, and centroid jitter; MCP strictQuality gate & slot auto-upgrade work atomically', () => {
  const palette = PIXEL_FORGE_PALETTES[1].colors;

  // 1. Opaque box (failed bg strip)
  const opaqueRep = auditSpriteImageQuality(makeOpaqueBoxRgba(16, 16), 16, 16, {
    requireTransparency: true,
    checkEdgeClipping: true,
  });
  assert.equal(opaqueRep.pass, false);
  assert.ok(opaqueRep.blockers.some((b) => /opaque|background/i.test(b)));

  // 2. Empty frame
  const emptyRep = auditSpriteImageQuality(new Uint8Array(16 * 16 * 4), 16, 16, {
    requireTransparency: true,
  });
  assert.equal(emptyRep.pass, false);
  assert.ok(emptyRep.blockers.some((b) => /empty|blank/i.test(b)));

  // 3. Edge clipping
  const clipRep = auditSpriteImageQuality(makeEdgeClippedSpriteRgba(16, 16), 16, 16, {
    requireTransparency: true,
    checkEdgeClipping: true,
  });
  assert.equal(clipRep.pass, true);
  assert.ok(clipRep.warnings.some((w) => /edge|clipped/i.test(w)));

  // 4. Multi-frame centroid jitter
  const jitterRgba = makeJitterSheetRgba(4, 16, 16);
  const jitterAi = auditSpriteImageQuality(jitterRgba, 64, 16, {
    sheetCols: 4,
    sheetRows: 1,
    origin: 'ai_static',
  });
  assert.equal(jitterAi.pass, false);
  assert.ok(jitterAi.metrics.maxCentroidDriftPx > 3);
  assert.ok(jitterAi.blockers.some((b) => /jitter/i.test(b)));

  const jitterHuman = auditSpriteImageQuality(jitterRgba, 64, 16, {
    sheetCols: 4,
    sheetRows: 1,
    origin: 'human_cc0',
  });
  assert.equal(jitterHuman.pass, true);
  assert.ok(jitterHuman.warnings.some((w) => /drift/i.test(w)));

  // 5. Clean transparent sprite passes with high score
  const cleanRep = auditSpriteImageQuality(makeCenteredTransparentSpriteRgba(16, 16, 3), 16, 16, {
    requireTransparency: true,
    checkEdgeClipping: true,
    paletteHex: palette,
  });
  assert.equal(cleanRep.pass, true);
  assert.ok(cleanRep.score >= 85);

  // 6. MCP read-only audit_assets(pngBase64) + ingest_image strictQuality true vs false + slot upgrade
  const mcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT);
  assert.equal(
    mcp.session.dispatch({
      type: 'set_asset_spec',
      spec: {
        theme: 'obsidian_crypt',
        paletteId: 'obsidian_dungeon',
        tileSize: 32,
        slots: {
          hero_idle_slot: {
            id: 'hero_idle_slot',
            role: 'hero_idle',
            expectedOrigin: 'human_custom',
            status: 'placeholder',
          },
        },
      },
    }).ok,
    true,
  );

  const opaqueB64 = encodePngB64(makeOpaqueBoxRgba(16, 16), 16, 16);
  const revBefore = mcp.session.getRevision();

  // Read-only audit_assets with pngBase64
  const onDemandAudit = mcp.invokeTool('audit_assets', {
    pngBase64: opaqueB64,
    role: 'hero_idle',
    origin: 'human_custom',
  });
  assert.equal(onDemandAudit.isError, false);
  assert.equal(mcp.session.getRevision(), revBefore, 'audit_assets must remain read-only');
  assert.equal((onDemandAudit.structuredContent as { imageQuality: { pass: boolean } }).imageQuality.pass, false);

  // strictQuality: true rejects and leaves revision unchanged
  const strictReject = mcp.invokeTool('ingest_image', {
    id: 'hero_opaque_fail',
    pngBase64: opaqueB64,
    profile: 'sprite',
    origin: 'human_custom',
    role: 'hero_idle',
    slotId: 'hero_idle_slot',
    strictQuality: true,
  });
  assert.equal(strictReject.isError, true);
  assert.match(String((strictReject.structuredContent as { error: string }).error), /quality gate failed/i);
  assert.equal(mcp.session.getRevision(), revBefore);
  assert.equal(mcp.session.getProject().customSprites?.['hero_opaque_fail'], undefined);
  assert.equal(mcp.session.getProject().assetSpec?.slots['hero_idle_slot']?.status, 'placeholder');

  // strictQuality: false succeeds with warnings and upgrades slot to verified atomically
  const lenientOk = mcp.invokeTool('ingest_image', {
    id: 'hero_verified_sprite',
    pngBase64: opaqueB64,
    profile: 'sprite',
    origin: 'human_custom',
    role: 'hero_idle',
    slotId: 'hero_idle_slot',
    strictQuality: false,
    tags: ['hero', 'verified'],
  });
  assert.equal(lenientOk.isError, false, JSON.stringify(lenientOk.structuredContent));
  const lenData = lenientOk.structuredContent as {
    revision: number;
    warnings: string[];
    upgradedSlotId: string;
    quality: { pass: boolean };
  };
  assert.equal(lenData.revision, revBefore + 1);
  assert.equal(lenData.quality.pass, false);
  assert.ok(lenData.warnings.length > 0);
  assert.equal(lenData.upgradedSlotId, 'hero_idle_slot');

  const slotNow = mcp.session.getProject().assetSpec?.slots['hero_idle_slot'];
  assert.equal(slotNow?.status, 'verified');
  assert.equal(slotNow?.actualOrigin, 'human_custom');
  assert.equal(slotNow?.linkedSpriteId, 'hero_verified_sprite');

  const spriteNow = mcp.session.getProject().customSprites?.['hero_verified_sprite'];
  assert.equal(spriteNow?.origin, 'human_custom');
  assert.equal(spriteNow?.role, 'hero_idle');
  assert.deepEqual(spriteNow?.tags, ['hero', 'verified']);

  // Single Undo reverts both sprite and slot upgrade
  assert.equal(mcp.invokeTool('edit_ecs', { action: 'undo' }).isError, false);
  assert.equal(mcp.session.getProject().customSprites?.['hero_verified_sprite'], undefined);
  assert.equal(mcp.session.getProject().assetSpec?.slots['hero_idle_slot']?.status, 'placeholder');
});

test('HumanPackImporter preserves 1:1 lossless pixels, soft Oklab grading preserves exact alpha, and MCP human_lossless_sheet returns valid contact sheet image block + atomic Undo', () => {
  const sheet = makeHumanSheetRgba(16, 16);
  const palette = PIXEL_FORGE_PALETTES[1].colors;

  // 1. 1:1 lossless pixel equality when softGrade is omitted
  const slicedLossless = sliceHumanSpritesheet(sheet, {
    packId: 'cc0_crypt',
    tileWidth: 16,
    tileHeight: 16,
    origin: 'human_cc0',
  });
  assert.equal(slicedLossless.cells.length, 3, 'Empty 4th cell should be skipped');
  const cell0Decoded = decodeZlibB64ToRgba(slicedLossless.customSprites[0].rgbaB64!, 16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const sOff = (y * sheet.width + x) * 4;
      const dOff = (y * 16 + x) * 4;
      assert.equal(cell0Decoded[dOff], sheet.rgba[sOff]);
      assert.equal(cell0Decoded[dOff + 1], sheet.rgba[sOff + 1]);
      assert.equal(cell0Decoded[dOff + 2], sheet.rgba[sOff + 2]);
      assert.equal(cell0Decoded[dOff + 3], sheet.rgba[sOff + 3]);
    }
  }

  // 2. Soft Oklab grading preserves exact alpha silhouette byte-for-byte
  const graded = gradeRgbaSoftOklab(sheet.rgba, sheet.width, sheet.height, palette, 0.35);
  let rgbDiffCount = 0;
  for (let i = 0; i < sheet.width * sheet.height; i++) {
    const off = i * 4;
    assert.equal(graded[off + 3], sheet.rgba[off + 3], `Alpha must be exact at pixel ${i}`);
    if (graded[off] !== sheet.rgba[off] || graded[off + 1] !== sheet.rgba[off + 1] || graded[off + 2] !== sheet.rgba[off + 2]) {
      rgbDiffCount++;
    }
  }
  assert.ok(rgbDiffCount > 0, 'Soft Oklab grading should gently shift RGB values toward target palette');

  // 3. MCP ingest_image(mode: 'human_lossless_sheet') rejects ai_static, succeeds for human_cc0 with contact sheet PNG block + atomic Undo
  const mcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT);
  assert.equal(
    mcp.session.dispatch({
      type: 'set_asset_spec',
      spec: {
        theme: 'obsidian_crypt',
        paletteId: 'obsidian_dungeon',
        tileSize: 16,
        slots: {
          pack_floor: { id: 'pack_floor', role: 'floor', expectedOrigin: 'human_cc0', status: 'placeholder' },
        },
      },
    }).ok,
    true,
  );
  const sheetB64 = encodePngB64(sheet.rgba, sheet.width, sheet.height);
  const revBefore = mcp.session.getRevision();

  const rejectAi = mcp.invokeTool('ingest_image', {
    mode: 'human_lossless_sheet',
    origin: 'ai_static',
    pngBase64: sheetB64,
    tileWidth: 16,
    tileHeight: 16,
  });
  assert.equal(rejectAi.isError, true);
  assert.equal(mcp.session.getRevision(), revBefore);

  const okSheet = mcp.invokeTool('ingest_image', {
    id: 'cc0_dungeon_pack',
    name: 'CC0 Dungeon Pack',
    mode: 'human_lossless_sheet',
    origin: 'human_cc0',
    pngBase64: sheetB64,
    tileWidth: 16,
    tileHeight: 16,
    softGradeStrength: 0.25,
    slotId: 'pack_floor',
    returnContactSheet: true,
    cellTags: {
      0: { id: 'cc0_floor_cobble', name: 'Cobble Floor', role: 'floor', tags: ['ground'], createTileLayer: 'ground', solid: false },
      1: { id: 'cc0_wall_stone', name: 'Stone Wall', role: 'wall_top', createTileLayer: 'wall', solid: true },
      2: { id: 'cc0_brazier', name: 'Glowing Brazier', role: 'light_prop', createPrefab: true },
    },
  });
  assert.equal(okSheet.isError, false, JSON.stringify(okSheet.structuredContent));

  // Verify standard MCP image content block decodes as a valid PNG
  const imgBlock = okSheet.content.find((b: McpContentBlock) => b.type === 'image');
  assert.ok(imgBlock && imgBlock.type === 'image', 'human_lossless_sheet must return an MCP image block for the contact sheet');
  assert.equal(imgBlock.mimeType, 'image/png');
  const decodedContact = decodePngRgba(base64ToUint8(imgBlock.data));
  assert.ok(decodedContact.width > 0 && decodedContact.height > 0);

  const sData = okSheet.structuredContent as {
    mode: string;
    revision: number;
    cells: unknown[];
    contactSheetBytes: number;
    createdSpriteIds: string[];
    createdTileIds: number[];
    createdPrefabIds: string[];
    upgradedSlotId: string;
  };
  assert.equal(sData.mode, 'human_lossless_sheet');
  assert.equal(sData.revision, revBefore + 1);
  assert.equal(sData.cells.length, 3);
  assert.ok(sData.contactSheetBytes > 0);
  assert.deepEqual(sData.createdSpriteIds, ['cc0_floor_cobble', 'cc0_wall_stone', 'cc0_brazier']);
  assert.equal(sData.createdTileIds.length, 2);
  assert.deepEqual(sData.createdPrefabIds, ['prefab_cc0_brazier']);
  assert.equal(sData.upgradedSlotId, 'pack_floor');

  const projAfter = mcp.session.getProject();
  assert.equal(projAfter.customSprites?.['cc0_floor_cobble']?.origin, 'human_cc0');
  assert.equal(projAfter.customSprites?.['cc0_floor_cobble']?.role, 'floor');
  assert.ok(projAfter.prefabs['prefab_cc0_brazier']);
  assert.equal(projAfter.assetSpec?.slots['pack_floor']?.status, 'verified');

  // 1 atomic Undo reverts all sliced sprites, tileDefs, prefabs, and slot upgrade
  assert.equal(mcp.invokeTool('edit_ecs', { action: 'undo' }).isError, false);
  const projUndone = mcp.session.getProject();
  for (const sid of sData.createdSpriteIds) assert.equal(projUndone.customSprites?.[sid], undefined);
  for (const tid of sData.createdTileIds) assert.equal(Boolean(projUndone.worldMap?.tileDefs?.some((t) => t.id === tid)), false);
  assert.equal(projUndone.prefabs['prefab_cc0_brazier'], undefined);
  assert.equal(projUndone.assetSpec?.slots['pack_floor']?.status, 'placeholder');
});

test('MCP tools/list keeps EXACTLY 16 curated tools with anti-slop schemas on ingest_image and audit_assets', () => {
  const mcp = new PixerMcpSession(OBSIDIAN_CITADEL_PROJECT);
  const resp = mcp.handleRequest({ jsonrpc: '2.0', id: 99, method: 'tools/list' });
  assert.ok(resp && !resp.error);
  const tools = (resp.result as { tools: McpToolDescriptor[] }).tools;
  assert.equal(tools.length, 16, `Expected exactly 16 tools, got ${tools.length}`);

  const ingestTool = tools.find((t) => t.name === 'ingest_image');
  assert.ok(ingestTool);
  const ingestProps = ingestTool.inputSchema.properties as Record<string, unknown>;
  for (const field of ['mode', 'origin', 'role', 'slotId', 'strictQuality', 'tileWidth', 'tileHeight', 'softGradeStrength', 'cellTags', 'returnContactSheet']) {
    assert.ok(field in ingestProps, `ingest_image inputSchema must include "${field}"`);
  }

  const auditTool = tools.find((t) => t.name === 'audit_assets');
  assert.ok(auditTool);
  const auditProps = auditTool.inputSchema.properties as Record<string, unknown>;
  for (const field of ['pngBase64', 'role', 'origin', 'sheetCols', 'sheetRows']) {
    assert.ok(field in auditProps, `audit_assets inputSchema must include "${field}"`);
  }
});

test('PA-16 Sunbreeze Hamlet bundles 100% human_cc0 sprites & default CC0 WAV audio with zero soft-locks', () => {
  const valid = validateEcsProjectV2(SUNBREEZE_HAMLET_PROJECT);
  assert.equal(valid.ok, true, `Validation failed: ${valid.errors.join('; ')}`);

  const sprites = Object.values(SUNBREEZE_HAMLET_PROJECT.customSprites ?? {});
  assert.ok(sprites.length >= 20, `Expected >=20 CC0 sprites, got ${sprites.length}`);
  for (const s of sprites) {
    assert.equal(s.origin, 'human_cc0', `Sprite ${s.id} must be human_cc0`);
    assert.equal(s.id.startsWith('castle_'), false);
  }

  const mcp = new PixerMcpSession(SUNBREEZE_HAMLET_PROJECT);
  const audit = mcp.invokeTool('audit_assets', {});
  assert.equal(audit.isError, false);
  const a = audit.structuredContent as {
    ok: boolean;
    brokenSpriteRefs: unknown[];
    brokenModelRefs: unknown[];
    audioCoverage: { sfx: { bound: number }; tactile: { bound: number } };
    assetSpecGaps: { totalSlots: number; verifiedSlots: number; placeholderSlots: unknown[] };
  };
  assert.equal(a.ok, true, `audit_assets broken refs: ${JSON.stringify(a.brokenSpriteRefs)}`);
  assert.equal(a.brokenSpriteRefs.length, 0);
  assert.equal(a.brokenModelRefs.length, 0);
  assert.equal(a.audioCoverage.sfx.bound, 13);
  assert.equal(a.audioCoverage.tactile.bound, 6);
  assert.ok(a.assetSpecGaps.totalSlots >= 8);
  assert.equal(a.assetSpecGaps.verifiedSlots, a.assetSpecGaps.totalSlots);
  assert.equal(a.assetSpecGaps.placeholderSlots.length, 0);

  const bfs2d = analyzeWorldMapReachability(SUNBREEZE_HAMLET_PROJECT);
  assert.equal(bfs2d.pass, true, `PA-16 2D BFS soft-locks: ${JSON.stringify(bfs2d.softLockRisks)}`);
  const bfs3d = analyzeWorldMap3DReachability(SUNBREEZE_HAMLET_PROJECT);
  assert.equal(bfs3d.pass, true, `PA-16 3D BFS failed`);

  const rt = new EcsCartridgeRuntime(SUNBREEZE_HAMLET_PROJECT);
  for (let i = 0; i < 60; i++) {
    rt.step(1 / 60, { ...createEmptyInputState(), up: i < 20 }, DEFAULT_RUNTIME_PARAMS);
  }
  const snap = rt.snapshot(DEFAULT_RUNTIME_PARAMS);
  assert.ok(snap.entities.length >= 5);
  for (const ent of snap.entities) {
    assert.ok(Number.isFinite(ent.x) && Number.isFinite(ent.y), `Entity ${ent.id} position became NaN`);
  }
});
