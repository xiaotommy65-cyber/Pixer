/**
 * Deterministic generator: slices verified 100% CC0 human pixel art
 * (`tiny_town_tilemap.png` 16x16 + `hero_32x32_sheet.png` 32x32)
 * via Pixer's 1:1 lossless `HumanPackImporter` into `src/game/sunbreezeHamlet/SunbreezeSpritesData.ts`.
 */
import fs from 'node:fs';
import { decodePngRgba } from '../src/core/interop/PngDecoder.ts';
import { sliceHumanSpritesheet } from '../src/core/interop/HumanPackImporter.ts';
import type { EcsCustomSpriteDef } from '../src/core/ecs/EcsProjectSchema.ts';

const townPng = decodePngRgba(new Uint8Array(fs.readFileSync('public/assets/packs/cc0-starter/tiny_town_tilemap.png')));
const townSlice = sliceHumanSpritesheet(townPng, {
  packId: 'cc0_tinytown',
  tileWidth: 16,
  tileHeight: 16,
  origin: 'human_cc0',
  skipEmpty: false,
  maxCells: 128,
});

const heroPng = decodePngRgba(new Uint8Array(fs.readFileSync('public/assets/engine4/hero_32x32_sheet.png')));
const heroSlice = sliceHumanSpritesheet(heroPng, {
  packId: 'cc0_hero',
  tileWidth: 32,
  tileHeight: 32,
  origin: 'human_cc0',
  skipEmpty: false,
  maxCells: 16,
});

const TOWN_PICKS: ReadonlyArray<{ idx: number; id: string; name: string; role: EcsCustomSpriteDef['role'] }> = [
  { idx: 0, id: 'sb_grass_clean', name: '草地平鋪', role: 'floor' },
  { idx: 1, id: 'sb_grass_tuft', name: '青草微叢', role: 'floor' },
  { idx: 2, id: 'sb_flower_meadow', name: '晨花草地', role: 'floor' },
  { idx: 25, id: 'sb_dirt_path', name: '暖土步道', role: 'floor' },
  { idx: 43, id: 'sb_cobble_patch', name: '鵝卵石地磚', role: 'floor' },
  { idx: 65, id: 'sb_roof_terracotta', name: '紅瓦屋頂', role: 'wall_top' },
  { idx: 73, id: 'sb_wall_timber', name: '木構小屋牆', role: 'wall_side' },
  { idx: 84, id: 'sb_wall_window', name: '木窗小屋牆', role: 'wall_side' },
  { idx: 61, id: 'sb_roof_slate', name: '石板屋頂', role: 'wall_top' },
  { idx: 126, id: 'sb_wall_stone', name: '石磚矮牆', role: 'wall_side' },
  { idx: 85, id: 'sb_door_wood', name: '木門入口', role: 'door' },
  { idx: 28, id: 'sb_tree_pine', name: '松木綠樹', role: 'prop' },
  { idx: 27, id: 'sb_tree_autumn', name: '金黃秋樹', role: 'prop' },
  { idx: 29, id: 'sb_mushrooms', name: '林間紅菇', role: 'prop' },
  { idx: 45, id: 'sb_fence_wood', name: '木頭圍欄', role: 'prop' },
  { idx: 57, id: 'sb_cart_wood', name: '市集推車', role: 'furniture' },
  { idx: 83, id: 'sb_signpost', name: '木頭路牌', role: 'prop' },
  { idx: 93, id: 'sb_coin_gold', name: '市集金幣', role: 'prop' },
  { idx: 107, id: 'sb_clay_pot', name: '陶土罐子', role: 'light_prop' },
  { idx: 117, id: 'sb_silver_key', name: '工坊銀鑰', role: 'prop' },
];

const out: EcsCustomSpriteDef[] = [];
for (const pick of TOWN_PICKS) {
  const src = townSlice.customSprites[pick.idx];
  if (!src) throw new Error(`Missing Tiny Town tile ${pick.idx}`);
  out.push({
    id: pick.id,
    name: pick.name,
    width: src.width,
    height: src.height,
    kind: 'rgba_b64',
    rgbaB64: src.rgbaB64,
    origin: 'human_cc0',
    role: pick.role,
    tags: ['human_cc0', 'kenney_tiny_town', pick.role ?? 'prop'],
  });
}

const HERO_PICKS: ReadonlyArray<{ idx: number; id: string; name: string; role: EcsCustomSpriteDef['role'] }> = [
  { idx: 0, id: 'sb_hero_idle', name: '旅人待機', role: 'hero_idle' },
  { idx: 2, id: 'sb_hero_walk_1', name: '旅人步行 1', role: 'hero_walk' },
  { idx: 3, id: 'sb_hero_walk_2', name: '旅人步行 2', role: 'hero_walk' },
  { idx: 4, id: 'sb_hero_walk_3', name: '旅人步行 3', role: 'hero_walk' },
  { idx: 5, id: 'sb_hero_walk_4', name: '旅人步行 4', role: 'hero_walk' },
];

for (const pick of HERO_PICKS) {
  const src = heroSlice.customSprites[pick.idx];
  if (!src) throw new Error(`Missing hero frame ${pick.idx}`);
  out.push({
    id: pick.id,
    name: pick.name,
    width: src.width,
    height: src.height,
    kind: 'rgba_b64',
    rgbaB64: src.rgbaB64,
    origin: 'human_cc0',
    role: pick.role,
    tags: ['human_cc0', 'engine4_hero', pick.role ?? 'hero_idle'],
  });
}

const ts = `import type { EcsCustomSpriteDef } from '../../core/ecs/EcsProjectSchema.ts';\n\n/**\n * 100% Real Human CC0 Sprites (0% AI Slop):\n * 1:1 lossless slices from Kenney Tiny Town (CC0) & Engine4 Hero Sheet via HumanPackImporter.\n * Regenerate via: node --experimental-strip-types scripts/generate-sunbreeze-sprites.ts\n */\nexport const SUNBREEZE_CUSTOM_SPRITES: readonly EcsCustomSpriteDef[] = ${JSON.stringify(out, null, 2)};\n`;

fs.mkdirSync('src/game/sunbreezeHamlet', { recursive: true });
fs.writeFileSync('src/game/sunbreezeHamlet/SunbreezeSpritesData.ts', ts, 'utf8');
console.log(`Generated ${out.length} CC0 custom sprites (${Buffer.byteLength(ts, 'utf8')} bytes)`);
