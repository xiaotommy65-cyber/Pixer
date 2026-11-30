import {
  buildGreyboxPlaceholderSprite,
  checkAssetOriginPolicy,
  isSpriteBearingRole,
  validateAssetSlot,
  validateAssetSpec,
  type EcsAssetSlotDef,
  type EcsAssetSpecDef,
} from './EcsAssetSpec.ts';
import type { EcsProjectV2 } from './EcsProjectSchema.ts';
import { failOutcome, okOutcome, type EcsCommandHandlerOutcome } from './EcsStudioBatchHandlers.ts';

function cloneData<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}

export function handleSetAssetSpec(
  next: EcsProjectV2,
  spec: EcsAssetSpecDef,
  merge?: boolean,
): EcsCommandHandlerOutcome {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return failOutcome('美術規範格式錯誤', 'assetSpec must be an object');
  }

  let candidate: unknown = spec;
  if (merge && next.assetSpec) {
    const incoming = spec as unknown as Record<string, unknown>;
    if (
      incoming.slots !== undefined &&
      (!incoming.slots || typeof incoming.slots !== 'object' || Array.isArray(incoming.slots))
    ) {
      return failOutcome('美術規範驗證失敗', 'assetSpec.slots must be a record map');
    }
    const mergedSlots = {
      ...next.assetSpec.slots,
      ...((incoming.slots as Record<string, EcsAssetSlotDef> | undefined) ?? {}),
    };
    const merged: Record<string, unknown> = {
      ...next.assetSpec,
      ...incoming,
      slots: mergedSlots,
    };
    if (incoming.theme === undefined) merged.theme = next.assetSpec.theme;
    if (incoming.tileSize === undefined) merged.tileSize = next.assetSpec.tileSize;
    candidate = merged;
  }

  const errors = validateAssetSpec(candidate, 'assetSpec');
  if (errors.length > 0) {
    return { ok: false, summary: '美術規範驗證失敗', errors };
  }

  const cleaned = cloneData(candidate as EcsAssetSpecDef);
  next.assetSpec = cleaned;
  const count = Object.keys(cleaned.slots).length;
  return okOutcome(merge ? `合併更新美術規範「${cleaned.theme}」(${count} 個槽位)` : `設定美術規範「${cleaned.theme}」(${count} 個槽位)`);
}

export function handleUpsertAssetSlot(
  next: EcsProjectV2,
  slot: EcsAssetSlotDef,
): EcsCommandHandlerOutcome {
  if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
    return failOutcome('資產槽位格式錯誤', 'slot must be an object');
  }

  const errors = validateAssetSlot(slot, 'slot');
  if (errors.length === 0) {
    for (const origin of [slot.expectedOrigin, slot.actualOrigin]) {
      if (!origin) continue;
      const check = checkAssetOriginPolicy({ origin, role: slot.role });
      if (!check.ok) errors.push(check.reason);
    }
  }
  if (errors.length > 0) {
    return { ok: false, summary: '資產槽位驗證失敗', errors };
  }

  if (!next.assetSpec) {
    next.assetSpec = {
      theme: next.meta.title || 'default',
      tileSize: next.worldMap?.tileSize ?? 32,
      slots: {},
    };
  }

  const cleaned = cloneData(slot);
  next.assetSpec.slots[cleaned.id] = cleaned;
  return okOutcome(`更新資產槽位「${cleaned.id}」(${cleaned.role} · ${cleaned.status})`);
}

export function handleGenerateGreyboxPlaceholders(
  next: EcsProjectV2,
  overwriteExisting?: boolean,
): EcsCommandHandlerOutcome {
  const spec = next.assetSpec;
  if (!spec || !spec.slots || Object.keys(spec.slots).length === 0) {
    return failOutcome('尚未定義美術規範或資產槽位', 'No assetSpec slots defined');
  }

  let generatedCount = 0;
  let lastSpriteId: string | undefined;

  for (const slot of Object.values(spec.slots)) {
    if (!isSpriteBearingRole(slot.role)) continue;
    const sprite = buildGreyboxPlaceholderSprite(slot, spec.tileSize);
    const existing = next.customSprites?.[sprite.id];
    if (existing && !overwriteExisting) {
      if (!slot.linkedSpriteId) slot.linkedSpriteId = sprite.id;
      continue;
    }

    if (!next.customSprites) next.customSprites = {};
    next.customSprites[sprite.id] = sprite;
    slot.linkedSpriteId = sprite.id;
    slot.actualOrigin = 'procedural';
    if (overwriteExisting || slot.status !== 'verified') {
      slot.status = 'placeholder';
    }
    generatedCount++;
    lastSpriteId = sprite.id;
  }

  return okOutcome(
    `已生成 ${generatedCount} 個灰盒佔位精靈`,
    lastSpriteId ? { createdSpriteId: lastSpriteId } : undefined,
  );
}
