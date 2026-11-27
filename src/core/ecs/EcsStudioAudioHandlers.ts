import {
  isSafeManifestAudioUrl,
  isValidAudioChannel,
  isValidAudioCueKey,
  validateAudioManifest,
  type EcsAudioChannel,
  type EcsAudioManifestDef,
} from './EcsAudioSchema.ts';
import type { EcsProjectV2 } from './EcsProjectSchema.ts';
import { failOutcome, okOutcome, type EcsCommandHandlerOutcome } from './EcsStudioBatchHandlers.ts';

const CHANNELS: readonly EcsAudioChannel[] = ['bgm', 'sfx', 'tactile'];

function cleanAudioManifest(raw: EcsAudioManifestDef): EcsAudioManifestDef | undefined {
  const out: EcsAudioManifestDef = {};
  if (typeof raw.baseUrl === 'string' && raw.baseUrl.trim().length > 0) {
    out.baseUrl = raw.baseUrl.trim();
  }
  for (const ch of CHANNELS) {
    const src = raw[ch] as Record<string, string | undefined> | undefined;
    if (!src) continue;
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(src)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        cleaned[k] = v.trim();
      }
    }
    if (Object.keys(cleaned).length > 0) {
      (out as Record<string, unknown>)[ch] = cleaned;
    }
  }
  if (out.baseUrl === undefined && !out.bgm && !out.sfx && !out.tactile) {
    return undefined;
  }
  return out;
}

export function handleSetAudioManifest(
  next: EcsProjectV2,
  manifest: EcsAudioManifestDef,
  merge?: boolean,
): EcsCommandHandlerOutcome {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return failOutcome('音訊清單格式錯誤', 'audioManifest must be an object');
  }

  let candidate: unknown = manifest;
  if (merge && next.audioManifest) {
    const incoming = manifest as Record<string, unknown>;
    for (const ch of CHANNELS) {
      const val = incoming[ch];
      if (val !== undefined && (!val || typeof val !== 'object' || Array.isArray(val))) {
        return failOutcome('音訊清單驗證失敗', `audioManifest.${ch} must be a record map`);
      }
    }
    const merged: Record<string, unknown> = {
      ...(next.audioManifest.baseUrl !== undefined ? { baseUrl: next.audioManifest.baseUrl } : {}),
    };
    if (incoming.baseUrl !== undefined) {
      merged.baseUrl = incoming.baseUrl;
    }
    for (const ch of CHANNELS) {
      const prevMap = next.audioManifest[ch] as Record<string, unknown> | undefined;
      const incMap = incoming[ch] as Record<string, unknown> | undefined;
      if (prevMap || incMap) {
        merged[ch] = { ...(prevMap ?? {}), ...(incMap ?? {}) };
      }
    }
    candidate = merged;
  }

  const errors = validateAudioManifest(candidate, 'audioManifest');
  if (errors.length > 0) {
    return { ok: false, summary: '音訊清單驗證失敗', errors };
  }

  const cleaned = cleanAudioManifest(candidate as EcsAudioManifestDef);
  if (cleaned) {
    next.audioManifest = cleaned;
    return okOutcome(merge ? '合併更新專案音訊清單' : '更新專案音訊清單');
  }
  delete next.audioManifest;
  return okOutcome('清除專案音訊清單');
}

export function handleUpsertAudioCue(
  next: EcsProjectV2,
  channel: EcsAudioChannel,
  key: string,
  url: string,
): EcsCommandHandlerOutcome {
  if (!isValidAudioChannel(channel)) {
    return failOutcome('無效的音訊通道', `Invalid audio channel: ${String(channel)}`);
  }
  if (typeof key !== 'string' || !isValidAudioCueKey(channel, key)) {
    return failOutcome('無效的音訊鍵名', `Invalid ${channel} audio cue key: ${String(key)}`);
  }
  if (typeof url !== 'string' || !isSafeManifestAudioUrl(url, next.audioManifest?.baseUrl)) {
    return failOutcome('音訊 URL 不安全或無效', `Unsafe or invalid audio URL for ${channel}.${key}`);
  }

  const manifest: EcsAudioManifestDef = next.audioManifest ? { ...next.audioManifest } : {};
  const prevMap = (manifest[channel] as Record<string, string> | undefined) ?? {};
  (manifest as Record<string, unknown>)[channel] = {
    ...prevMap,
    [key]: url.trim(),
  };
  next.audioManifest = manifest;
  return okOutcome(`設定音訊素材 ${channel}.${key}`);
}

export function handleRemoveAudioCue(
  next: EcsProjectV2,
  channel: EcsAudioChannel,
  key: string,
): EcsCommandHandlerOutcome {
  if (!isValidAudioChannel(channel)) {
    return failOutcome('無效的音訊通道', `Invalid audio channel: ${String(channel)}`);
  }
  if (typeof key !== 'string' || !isValidAudioCueKey(channel, key)) {
    return failOutcome('無效的音訊鍵名', `Invalid ${channel} audio cue key: ${String(key)}`);
  }
  const existingMap = next.audioManifest?.[channel] as Record<string, string> | undefined;
  if (!existingMap || existingMap[key] === undefined) {
    return failOutcome('找不到音訊素材', `Audio cue not found: ${channel}.${key}`);
  }

  const updatedMap = { ...existingMap };
  delete updatedMap[key];
  const manifest: EcsAudioManifestDef = { ...next.audioManifest };
  if (Object.keys(updatedMap).length > 0) {
    (manifest as Record<string, unknown>)[channel] = updatedMap;
  } else {
    delete (manifest as Record<string, unknown>)[channel];
  }
  const cleaned = cleanAudioManifest(manifest);
  if (cleaned) {
    next.audioManifest = cleaned;
  } else {
    delete next.audioManifest;
  }
  return okOutcome(`移除音訊素材 ${channel}.${key}`);
}
