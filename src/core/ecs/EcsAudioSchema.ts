import {
  isSafeAudioUrl,
  type ExternalAudioManifest,
  type SoundPreset,
  type TactileSwitchProfile,
} from '../audio/ExternalAudioBank.ts';
import type { BgmTheme } from '../types/WorldTypes.ts';

export const ECS_AUDIO_SFX_KEYS = [
  'jump', 'star', 'stomp', 'hurt', 'laser', 'key', 'win',
  'bounce', 'explode', 'ignite', 'snap', 'charge', 'rail',
] as const satisfies readonly SoundPreset[];

export const ECS_AUDIO_BGM_KEYS = [
  'meadow', 'starlight', 'dungeon', 'boss',
] as const satisfies readonly BgmTheme[];

export const ECS_AUDIO_TACTILE_KEYS = [
  'face', 'dpad', 'bumper', 'system', 'ui', 'stick',
] as const satisfies readonly TactileSwitchProfile[];

export type EcsAudioChannel = 'sfx' | 'bgm' | 'tactile';
export type EcsAudioManifestDef = ExternalAudioManifest;

/** Default CC0 external audio pack (Kenney Interface Sounds, zero procedural synthesis). */
export const DEFAULT_CC0_AUDIO_MANIFEST: Readonly<EcsAudioManifestDef> = {
  baseUrl: './assets/packs/cc0-starter/audio/',
  sfx: {
    jump: 'maximize_001.wav',
    star: 'glass_002.wav',
    stomp: 'drop_001.wav',
    hurt: 'error_008.wav',
    laser: 'glitch_003.wav',
    key: 'confirmation_001.wav',
    win: 'confirmation_004.wav',
    bounce: 'pluck_001.wav',
    explode: 'bong_001.wav',
    ignite: 'open_001.wav',
    snap: 'click_002.wav',
    charge: 'maximize_007.wav',
    rail: 'toggle_004.wav',
  },
  tactile: {
    face: 'click_002.wav',
    dpad: 'tick_002.wav',
    bumper: 'toggle_004.wav',
    system: 'back_001.wav',
    ui: 'back_001.wav',
    stick: 'tick_002.wav',
  },
};

const CHANNEL_KEY_SETS: Readonly<Record<EcsAudioChannel, ReadonlySet<string>>> = {
  sfx: new Set<string>(ECS_AUDIO_SFX_KEYS),
  bgm: new Set<string>(ECS_AUDIO_BGM_KEYS),
  tactile: new Set<string>(ECS_AUDIO_TACTILE_KEYS),
};

const AUDIO_CHANNELS: readonly EcsAudioChannel[] = ['bgm', 'sfx', 'tactile'];

export function isValidAudioChannel(raw: unknown): raw is EcsAudioChannel {
  return raw === 'sfx' || raw === 'bgm' || raw === 'tactile';
}

export function isValidAudioCueKey(channel: EcsAudioChannel, key: string): boolean {
  return CHANNEL_KEY_SETS[channel].has(key);
}

export function isSafeManifestAudioUrl(raw: string, baseUrl?: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.includes('..') || trimmed.includes('\\') || trimmed.startsWith('//') || /%2e%2e/i.test(trimmed)) {
    return false;
  }
  if (isSafeAudioUrl(trimmed)) return true;
  if (baseUrl && !trimmed.startsWith('/') && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    const joined = `${baseUrl.replace(/\/+$/, '')}/${trimmed.replace(/^\.\//, '')}`;
    return !joined.includes('..') && isSafeAudioUrl(joined);
  }
  return false;
}

export function validateAudioManifest(raw: unknown, label = 'audioManifest'): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return [`${label} must be an object`];
  }
  const m = raw as Record<string, unknown>;
  let validBaseUrl: string | undefined;

  if (m.baseUrl !== undefined) {
    if (typeof m.baseUrl !== 'string') {
      errors.push(`${label}.baseUrl must be a string URL`);
    } else if (!isSafeManifestAudioUrl(m.baseUrl)) {
      errors.push(`${label}.baseUrl contains an unsafe or invalid audio URL`);
    } else {
      validBaseUrl = m.baseUrl.trim();
    }
  }

  for (const channel of AUDIO_CHANNELS) {
    const map = m[channel];
    if (map === undefined) continue;
    if (!map || typeof map !== 'object' || Array.isArray(map)) {
      errors.push(`${label}.${channel} must be a record map`);
      continue;
    }
    for (const [key, val] of Object.entries(map as Record<string, unknown>)) {
      if (val === undefined) continue;
      if (!isValidAudioCueKey(channel, key)) {
        errors.push(`${label}.${channel}.${key} is not a valid ${channel} key`);
        continue;
      }
      if (typeof val !== 'string') {
        errors.push(`${label}.${channel}.${key} must be a string URL`);
        continue;
      }
      if (!isSafeManifestAudioUrl(val, validBaseUrl)) {
        errors.push(`${label}.${channel}.${key} contains an unsafe or invalid audio URL`);
      }
    }
  }

  return errors;
}
