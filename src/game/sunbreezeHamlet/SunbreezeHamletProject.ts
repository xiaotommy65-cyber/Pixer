import { DEFAULT_CC0_AUDIO_MANIFEST } from '../../core/ecs/EcsAudioSchema.ts';
import type { EcsCustomSpriteDef, EcsProjectV2 } from '../../core/ecs/EcsProjectSchema.ts';
import { createEmptyRoom, setRoomTile, type EcsMapRoomDef, type EcsTileDef } from '../../core/ecs/EcsTilemapTypes.ts';
import { SUNBREEZE_CUSTOM_SPRITES } from './SunbreezeSpritesData.ts';

export const SUNBREEZE_TILE_IDS = {
  GRASS: 201,
  GRASS_TUFT: 202,
  FLOWERS: 203,
  DIRT_PATH: 204,
  COBBLE: 205,
  TIMBER_HOUSE: 211,
  TIMBER_WINDOW_HOUSE: 212,
  STONE_HOUSE: 213,
  GROVE_GATE: 214,
  TREE_PINE: 221,
  TREE_AUTUMN: 222,
  MUSHROOMS: 223,
  FENCE_WOOD: 224,
  SIGNPOST: 225,
} as const;

const SUNBREEZE_SPRITE_MAP: Record<string, EcsCustomSpriteDef> = Object.fromEntries(
  SUNBREEZE_CUSTOM_SPRITES.map((s) => [s.id, s]),
);

const SUNBREEZE_TILE_DEFS: readonly EcsTileDef[] = [
  { id: SUNBREEZE_TILE_IDS.GRASS, name: '晴嵐綠草', layer: 'ground', sprite: 'sb_grass_clean', solid: false, roughness: 0.88, metallic: 0.0 },
  { id: SUNBREEZE_TILE_IDS.GRASS_TUFT, name: '微風草叢', layer: 'ground', sprite: 'sb_grass_tuft', solid: false, roughness: 0.88, metallic: 0.0 },
  { id: SUNBREEZE_TILE_IDS.FLOWERS, name: '晨花草坪', layer: 'ground', sprite: 'sb_flower_meadow', solid: false, roughness: 0.82, metallic: 0.02 },
  { id: SUNBREEZE_TILE_IDS.DIRT_PATH, name: '暖土步道', layer: 'ground', sprite: 'sb_dirt_path', solid: false, roughness: 0.92, metallic: 0.0 },
  { id: SUNBREEZE_TILE_IDS.COBBLE, name: '鵝卵石廣場', layer: 'ground', sprite: 'sb_cobble_patch', solid: false, roughness: 0.72, metallic: 0.05 },
  {
    id: SUNBREEZE_TILE_IDS.TIMBER_HOUSE,
    name: '紅瓦木屋',
    layer: 'wall',
    sprite: 'sb_roof_terracotta',
    sideSprite: 'sb_wall_timber',
    solid: true,
    extrudeH: 26,
    wallMaterial: 'timber',
    roughness: 0.76,
  },
  {
    id: SUNBREEZE_TILE_IDS.TIMBER_WINDOW_HOUSE,
    name: '晨窗木屋',
    layer: 'wall',
    sprite: 'sb_roof_terracotta',
    sideSprite: 'sb_wall_window',
    solid: true,
    extrudeH: 26,
    wallMaterial: 'timber',
    roughness: 0.72,
    ambientLight: { radius: 48, color: '#fde68a', intensity: 0.45 },
  },
  {
    id: SUNBREEZE_TILE_IDS.STONE_HOUSE,
    name: '石板工坊',
    layer: 'wall',
    sprite: 'sb_roof_slate',
    sideSprite: 'sb_wall_stone',
    solid: true,
    extrudeH: 26,
    wallMaterial: 'stone',
    roughness: 0.68,
  },
  {
    id: SUNBREEZE_TILE_IDS.GROVE_GATE,
    name: '林徑木閘門',
    layer: 'wall',
    sprite: 'sb_door_wood',
    sideSprite: 'sb_door_wood',
    solid: true,
    extrudeH: 22,
    wallMaterial: 'timber',
    unlockGlobal: 'grove_gate_open',
    unlockedSprite: 'sb_cobble_patch',
  },
  { id: SUNBREEZE_TILE_IDS.TREE_PINE, name: '青翠松樹', layer: 'wall', sprite: 'sb_tree_pine', sideSprite: 'sb_tree_pine', wallMaterial: 'timber', extrudeH: 16, solid: true, roughness: 0.85 },
  { id: SUNBREEZE_TILE_IDS.TREE_AUTUMN, name: '金黃秋楓', layer: 'wall', sprite: 'sb_tree_autumn', sideSprite: 'sb_tree_autumn', wallMaterial: 'timber', extrudeH: 16, solid: true, roughness: 0.82 },
  { id: SUNBREEZE_TILE_IDS.MUSHROOMS, name: '紅斑蕈叢', layer: 'decor', sprite: 'sb_mushrooms', solid: false, roughness: 0.7 },
  { id: SUNBREEZE_TILE_IDS.FENCE_WOOD, name: '原木圍籬', layer: 'wall', sprite: 'sb_fence_wood', sideSprite: 'sb_fence_wood', wallMaterial: 'timber', extrudeH: 10, solid: true, roughness: 0.85 },
  { id: SUNBREEZE_TILE_IDS.SIGNPOST, name: '木頭指路牌', layer: 'decor', sprite: 'sb_signpost', solid: false, roughness: 0.8 },
];

function buildMarketSquareRoom(): EcsMapRoomDef {
  const cols = 20;
  const rows = 14;
  const room = createEmptyRoom('market_square', '晨光市集廣場', cols, rows, SUNBREEZE_TILE_IDS.GRASS);
  room.wall.fill(0);
  room.ambientDarkness = 0.14;
  room.skyTop = '#60a5fa';
  room.skyBottom = '#fde68a';
  room.wallExtrudeH = 26;
  room.editorFocusY = 0;

  // Perimeter trees & wooden fence border
  for (let c = 0; c < cols; c++) {
    setRoomTile(room, 'wall', c, 0, c % 3 === 0 ? SUNBREEZE_TILE_IDS.TREE_AUTUMN : SUNBREEZE_TILE_IDS.TREE_PINE);
    setRoomTile(room, 'wall', c, rows - 1, SUNBREEZE_TILE_IDS.FENCE_WOOD);
  }
  for (let r = 1; r < rows - 1; r++) {
    setRoomTile(room, 'wall', 0, r, SUNBREEZE_TILE_IDS.TREE_PINE);
    setRoomTile(room, 'wall', cols - 1, r, SUNBREEZE_TILE_IDS.TREE_PINE);
  }

  // North forest gate (cols 9..10, unlocked by silver workshop key)
  setRoomTile(room, 'wall', 9, 0, 0);
  setRoomTile(room, 'wall', 10, 0, 0);
  setRoomTile(room, 'wall', 9, 0, SUNBREEZE_TILE_IDS.GROVE_GATE);
  setRoomTile(room, 'wall', 10, 0, SUNBREEZE_TILE_IDS.GROVE_GATE);

  // Dirt promenade & cobblestone market plaza
  for (let r = 1; r < rows - 1; r++) {
    setRoomTile(room, 'ground', 9, r, SUNBREEZE_TILE_IDS.DIRT_PATH);
    setRoomTile(room, 'ground', 10, r, SUNBREEZE_TILE_IDS.DIRT_PATH);
  }
  for (let c = 2; c < cols - 2; c++) {
    setRoomTile(room, 'ground', c, 7, SUNBREEZE_TILE_IDS.DIRT_PATH);
  }
  for (let r = 5; r <= 8; r++) {
    for (let c = 8; c <= 11; c++) {
      setRoomTile(room, 'ground', c, r, SUNBREEZE_TILE_IDS.COBBLE);
    }
  }

  // Sunlit flower patches & grass tufts
  for (const [fc, fr] of [[3, 9], [4, 10], [6, 11], [13, 10], [15, 9], [16, 11]]) {
    setRoomTile(room, 'ground', fc, fr, SUNBREEZE_TILE_IDS.FLOWERS);
  }
  for (const [tc, tr] of [[2, 11], [7, 4], [12, 4], [17, 10]]) {
    setRoomTile(room, 'ground', tc, tr, SUNBREEZE_TILE_IDS.GRASS_TUFT);
  }

  // West bakery & east stone smithy cottages (extruded HD-2D cottages!)
  for (let c = 2; c <= 5; c++) {
    setRoomTile(room, 'wall', c, 2, c % 2 === 0 ? SUNBREEZE_TILE_IDS.TIMBER_WINDOW_HOUSE : SUNBREEZE_TILE_IDS.TIMBER_HOUSE);
    setRoomTile(room, 'wall', c, 3, c % 2 === 1 ? SUNBREEZE_TILE_IDS.TIMBER_WINDOW_HOUSE : SUNBREEZE_TILE_IDS.TIMBER_HOUSE);
  }
  for (let c = 14; c <= 17; c++) {
    setRoomTile(room, 'wall', c, 2, SUNBREEZE_TILE_IDS.STONE_HOUSE);
    setRoomTile(room, 'wall', c, 3, c === 15 ? SUNBREEZE_TILE_IDS.TIMBER_WINDOW_HOUSE : SUNBREEZE_TILE_IDS.STONE_HOUSE);
  }

  setRoomTile(room, 'decor', 11, 2, SUNBREEZE_TILE_IDS.SIGNPOST);
  setRoomTile(room, 'decor', 3, 11, SUNBREEZE_TILE_IDS.MUSHROOMS);
  setRoomTile(room, 'wall', 16, 10, SUNBREEZE_TILE_IDS.TREE_AUTUMN);

  return room;
}

function buildPineGroveRoom(): EcsMapRoomDef {
  const cols = 18;
  const rows = 12;
  const room = createEmptyRoom('pine_grove', '靜謐松林聖丘', cols, rows, SUNBREEZE_TILE_IDS.GRASS_TUFT);
  room.wall.fill(0);
  room.ambientDarkness = 0.16;
  room.skyTop = '#38bdf8';
  room.skyBottom = '#fef3c7';
  room.wallExtrudeH = 24;
  room.editorFocusY = 0;

  for (let c = 0; c < cols; c++) {
    setRoomTile(room, 'wall', c, 0, c % 2 === 0 ? SUNBREEZE_TILE_IDS.TREE_AUTUMN : SUNBREEZE_TILE_IDS.TREE_PINE);
    setRoomTile(room, 'wall', c, rows - 1, SUNBREEZE_TILE_IDS.TREE_PINE);
  }
  for (let r = 1; r < rows - 1; r++) {
    setRoomTile(room, 'wall', 0, r, SUNBREEZE_TILE_IDS.TREE_PINE);
    setRoomTile(room, 'wall', cols - 1, r, SUNBREEZE_TILE_IDS.TREE_AUTUMN);
  }

  // Open south return gateway
  setRoomTile(room, 'wall', 8, rows - 1, 0);
  setRoomTile(room, 'wall', 9, rows - 1, 0);

  for (let r = 4; r < rows; r++) {
    setRoomTile(room, 'ground', 8, r, SUNBREEZE_TILE_IDS.DIRT_PATH);
    setRoomTile(room, 'ground', 9, r, SUNBREEZE_TILE_IDS.DIRT_PATH);
  }
  for (let r = 3; r <= 6; r++) {
    for (let c = 7; c <= 10; c++) {
      setRoomTile(room, 'ground', c, r, SUNBREEZE_TILE_IDS.COBBLE);
    }
  }
  for (const [fc, fr] of [[4, 4], [5, 8], [12, 4], [13, 8]]) {
    setRoomTile(room, 'ground', fc, fr, SUNBREEZE_TILE_IDS.FLOWERS);
  }
  setRoomTile(room, 'decor', 6, 3, SUNBREEZE_TILE_IDS.MUSHROOMS);
  setRoomTile(room, 'decor', 11, 3, SUNBREEZE_TILE_IDS.MUSHROOMS);
  setRoomTile(room, 'wall', 4, 2, SUNBREEZE_TILE_IDS.STONE_HOUSE);
  setRoomTile(room, 'wall', 13, 2, SUNBREEZE_TILE_IDS.STONE_HOUSE);

  return room;
}

export const SUNBREEZE_HAMLET_PROJECT: EcsProjectV2 = {
  schemaVersion: 2,
  meta: {
    id: 'sunbreeze-hamlet',
    code: 'PA-16',
    title: '晴嵐微鎮：晨光市集',
    subtitle: '100% 真實人類 CC0 像素基底 × Kenney 實錄音效 × 零 AI Slop 示範',
    genre: 'HD-2D 人類CC0微鎮',
    accentHex: '#f59e0b',
    controlsHint: 'WASD 移動 · J / A 互動 · Space / B 衝刺 · 尋得工坊銀鑰前往靜謐松林！',
    goalHint: '收集市集金幣與工坊銀鑰解開北側木閘門，前往松林聖丘拾取晨光聖物！',
  },
  viewport: { preset: 'hd_plus', width: 640, height: 360 },
  atmosphere: {
    skyTop: '#60a5fa',
    skyBottom: '#fde68a',
    ambientDarkness: 0.14,
    gridLines: false,
    shadowOcclusion: true,
    shadowStrength: 0.72,
    shadowSoftness: 0.45,
    tiltShiftBlur: 0.3,
    tiltShiftFocusY: 0.52,
    ambientParticles: 'fireflies',
    ambientParticleDensity: 0.5,
    juiceScale: 1.0,
  },
  projection: {
    mode: 'hd2d_3d',
    pitchDeg: 40,
    fovDeg: 38,
    wallHeightScale: 1.15,
    billboardTiltDeg: 12,
    obliqueShadowAlpha: 0.36,
    elevationScale: 1.0,
    perspectiveSkew: 0.05,
    activeDimensionMask: 3,
    inactiveDimAlpha: 0.35,
    allowDimensionShift: false,
  },
  assetSpec: {
    theme: 'sunlit_cozy_hamlet',
    paletteId: 'cozy_vn',
    perspectiveHint: 'hd2d_3d',
    lightDirection: 'warm_morning_sun',
    tileSize: 32,
    heroSize: [32, 32],
    slots: {
      grass_floor: { id: 'grass_floor', role: 'floor', targetWidth: 16, targetHeight: 16, expectedOrigin: 'human_cc0', actualOrigin: 'human_cc0', status: 'verified', linkedSpriteId: 'sb_grass_clean' },
      cottage_roof: { id: 'cottage_roof', role: 'wall_top', targetWidth: 16, targetHeight: 16, expectedOrigin: 'human_cc0', actualOrigin: 'human_cc0', status: 'verified', linkedSpriteId: 'sb_roof_terracotta' },
      cottage_wall: { id: 'cottage_wall', role: 'wall_side', targetWidth: 16, targetHeight: 16, expectedOrigin: 'human_cc0', actualOrigin: 'human_cc0', status: 'verified', linkedSpriteId: 'sb_wall_timber' },
      town_hero_idle: { id: 'town_hero_idle', role: 'hero_idle', targetWidth: 32, targetHeight: 32, expectedOrigin: 'human_cc0', actualOrigin: 'human_cc0', status: 'verified', linkedSpriteId: 'sb_hero_idle' },
      town_hero_walk: { id: 'town_hero_walk', role: 'hero_walk', targetWidth: 32, targetHeight: 32, expectedOrigin: 'human_cc0', actualOrigin: 'human_cc0', status: 'verified', linkedSpriteId: 'sb_hero_walk_1' },
      market_cart: { id: 'market_cart', role: 'furniture', targetWidth: 16, targetHeight: 16, expectedOrigin: 'human_cc0', actualOrigin: 'human_cc0', status: 'verified', linkedSpriteId: 'sb_cart_wood' },
      lantern_pot: { id: 'lantern_pot', role: 'light_prop', targetWidth: 16, targetHeight: 16, expectedOrigin: 'human_cc0', actualOrigin: 'human_cc0', status: 'verified', linkedSpriteId: 'sb_clay_pot' },
      silver_key: { id: 'silver_key', role: 'prop', targetWidth: 16, targetHeight: 16, expectedOrigin: 'human_cc0', actualOrigin: 'human_cc0', status: 'verified', linkedSpriteId: 'sb_silver_key' },
    },
  },
  audioManifest: DEFAULT_CC0_AUDIO_MANIFEST,
  customSprites: SUNBREEZE_SPRITE_MAP,
  worldMap: {
    tileSize: 32,
    startRoomId: 'market_square',
    rooms: [buildMarketSquareRoom(), buildPineGroveRoom()],
    portals: [
      {
        id: 'market_to_grove',
        name: '北行林徑木閘門',
        fromRoomId: 'market_square',
        col: 9,
        row: 0,
        cols: 2,
        rows: 1,
        toRoomId: 'pine_grove',
        targetX: 272,
        targetY: 320,
        requiresGlobal: 'grove_gate_open',
        lockedHint: '請先前往東側廣場取得「工坊銀鑰」開啟林徑木閘門！',
      },
      {
        id: 'grove_to_market',
        name: '返回晨光市集',
        fromRoomId: 'pine_grove',
        col: 8,
        row: 11,
        cols: 2,
        rows: 1,
        toRoomId: 'market_square',
        targetX: 304,
        targetY: 64,
      },
    ],
    tileDefs: [...SUNBREEZE_TILE_DEFS],
    heroConfig: {
      walkSpriteA: 'sb_hero_walk_1',
      walkSpriteB: 'sb_hero_walk_3',
      slashColor: '#fde68a',
      slashReach: 40,
      dashSpeedMultiplier: 2.2,
    },
    interactions: [
      {
        tag: 'market_coin',
        trigger: 'touch',
        radius: 24,
        oneShot: true,
        destroyOnUse: true,
        addGlobal: 'coins_found',
        addGlobalDelta: 1,
        scoreDelta: 100,
        popupText: '拾獲市集金幣 (+1)',
        popupColor: '#fbbf24',
        soundEvent: 'star',
      },
      {
        tag: 'workshop_key',
        trigger: 'touch',
        radius: 26,
        oneShot: true,
        destroyOnUse: true,
        setGlobal: 'grove_gate_open',
        setGlobalValue: 1,
        scoreDelta: 200,
        popupText: '取得工坊銀鑰！北側木閘門已開啟',
        popupColor: '#93c5fd',
        soundEvent: 'key',
      },
      {
        tag: 'harvest_relic',
        trigger: 'touch',
        radius: 28,
        oneShot: true,
        destroyOnUse: true,
        setGlobal: 'sunbreeze_complete',
        setGlobalValue: 1,
        scoreDelta: 500,
        popupText: '尋獲晨光聖物！晴嵐微鎮旅程圓滿完成',
        popupColor: '#fde047',
        soundEvent: 'win',
      },
    ],
  },
  paths: {},
  animations: [
    {
      id: 'anim_sb_traveler',
      initialState: 'idle',
      clips: [
        { name: 'idle', frames: ['sb_hero_idle'], fps: 3, loop: true },
        { name: 'walk', frames: ['sb_hero_walk_1', 'sb_hero_walk_2', 'sb_hero_walk_3', 'sb_hero_walk_4'], fps: 8, loop: true },
      ],
      transitions: [
        { from: 'idle', to: 'walk', param: 'speed', op: 'gt', value: 10, priority: 2 },
        { from: 'walk', to: 'idle', param: 'speed', op: 'lte', value: 10, priority: 1 },
      ],
    },
  ],
  prefabs: {
    market_coin: {
      id: 'market_coin',
      name: '市集金幣',
      category: 'collectible',
      components: {
        transform: { x: 0, y: 0, w: 20, h: 20, zOrder: 18 },
        sprite: { sprite: 'sb_coin_gold', metallic: 0.78, roughness: 0.2, emissive: 0.25, castShadow: false },
        collider: { radius: 10, isSolid: false },
        tag: 'market_coin',
      },
    },
    workshop_key: {
      id: 'workshop_key',
      name: '工坊銀鑰',
      category: 'key',
      components: {
        transform: { x: 0, y: 0, w: 24, h: 24, zOrder: 18 },
        sprite: { sprite: 'sb_silver_key', metallic: 0.85, roughness: 0.18, emissive: 0.35, castShadow: true },
        light: { radius: 84, color: '#93c5fd', intensity: 0.72 },
        collider: { radius: 12, isSolid: false },
        tag: 'workshop_key',
      },
    },
    lantern_pot: {
      id: 'lantern_pot',
      name: '暖燈陶罐',
      category: 'prop',
      components: {
        transform: { x: 0, y: 0, w: 28, h: 28, zOrder: 16 },
        sprite: { sprite: 'sb_clay_pot', metallic: 0.12, roughness: 0.65, emissive: 0.25, castShadow: true },
        light: { radius: 96, color: '#fbbf24', intensity: 0.75 },
        tag: 'lantern_pot',
      },
    },
    market_cart: {
      id: 'market_cart',
      name: '晨光市集推車',
      category: 'furniture',
      components: {
        transform: { x: 0, y: 0, w: 32, h: 32, zOrder: 18 },
        sprite: { sprite: 'sb_cart_wood', metallic: 0.08, roughness: 0.78, castShadow: true },
        tag: 'market_cart',
      },
    },
  },
  entities: [
    {
      id: 'hero',
      name: '晴嵐旅人',
      roomId: 'market_square',
      components: {
        transform: { x: 304, y: 352, w: 32, h: 32, zOrder: 30 },
        body2d: { vx: 0, vy: 0, gravityScale: 0, drag: 10 },
        sprite: { sprite: 'sb_hero_idle', metallic: 0.15, roughness: 0.55, castShadow: true },
        light: { radius: 108, color: '#fffbeb', intensity: 0.55 },
        health: { hp: 8, maxHp: 8, team: 1 },
        collider: { radius: 11, isSolid: false },
        characterMotor2d: { moveSpeed: 136, topDown: true, dashSpeed: 290, dashDurationSec: 0.16, dashCooldownSec: 0.5 },
        animatorId: 'anim_sb_traveler',
        scripts: ['sunbreeze_victory_check'],
        tag: 'hero',
      },
    },
    { id: 'cart_west', name: '麵包市集推車', prefabId: 'market_cart', roomId: 'market_square', components: {}, overrides: { transform: { x: 160, y: 200 } } },
    { id: 'cart_east', name: '鐵匠補給推車', prefabId: 'market_cart', roomId: 'market_square', components: {}, overrides: { transform: { x: 448, y: 200 } } },
    { id: 'pot_lamp_w', name: '廣場西燈罐', prefabId: 'lantern_pot', roomId: 'market_square', components: {}, overrides: { transform: { x: 240, y: 176 } } },
    { id: 'pot_lamp_e', name: '廣場東燈罐', prefabId: 'lantern_pot', roomId: 'market_square', components: {}, overrides: { transform: { x: 368, y: 176 } } },
    { id: 'coin_w', name: '西側市集金幣', prefabId: 'market_coin', roomId: 'market_square', components: {}, overrides: { transform: { x: 128, y: 256 } } },
    { id: 'coin_s', name: '南門金幣', prefabId: 'market_coin', roomId: 'market_square', components: {}, overrides: { transform: { x: 304, y: 256 } } },
    { id: 'key_east', name: '工坊銀鑰', prefabId: 'workshop_key', roomId: 'market_square', components: {}, overrides: { transform: { x: 512, y: 256 } } },
    { id: 'grove_lamp_l', name: '松林左燈罐', prefabId: 'lantern_pot', roomId: 'pine_grove', components: {}, overrides: { transform: { x: 208, y: 160 } } },
    { id: 'grove_lamp_r', name: '松林右燈罐', prefabId: 'lantern_pot', roomId: 'pine_grove', components: {}, overrides: { transform: { x: 336, y: 160 } } },
    {
      id: 'harvest_relic',
      name: '晨光金壺聖物',
      roomId: 'pine_grove',
      components: {
        transform: { x: 272, y: 112, w: 32, h: 32, zOrder: 22 },
        sprite: { sprite: 'sb_clay_pot', tint: '#fde047', metallic: 0.72, roughness: 0.22, emissive: 0.55, castShadow: true },
        light: { radius: 132, color: '#fde047', intensity: 0.9 },
        collider: { radius: 14, isSolid: false },
        tag: 'harvest_relic',
      },
    },
  ],
  scripts: {
    sunbreeze_victory_check: {
      id: 'sunbreeze_victory_check',
      name: '晨光聖物通關判定',
      rules: [
        {
          trigger: { on: 'tick' },
          when: [{ kind: 'global', key: 'sunbreeze_complete', op: 'gte', value: 1 }],
          ops: [{ op: 'set_status', status: 'won' }],
        },
      ],
    },
  },
  globals: {
    coins_found: 0,
    grove_gate_open: 0,
    sunbreeze_complete: 0,
  },
  hud: [
    { kind: 'bar', x: 16, y: 14, w: 120, h: 10, label: '市集金幣', globalKey: 'coins_found', maxVal: 2, color: '#fbbf24' },
    { kind: 'bar', x: 488, y: 14, w: 136, h: 10, label: '林徑銀鑰', globalKey: 'grove_gate_open', maxVal: 1, color: '#93c5fd' },
  ],
};
