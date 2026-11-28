import type { SpriteId } from '../assets/TextureAtlas.ts';
import type { EcsModel3DDef } from '../core/ecs/EcsModel3D.ts';
import type { EcsProjectV2 } from '../core/ecs/EcsProjectSchema.ts';
import type { EcsStudioCommand } from '../core/ecs/EcsStudioSession.ts';
import { sanitizeInteropId } from '../core/interop/InteropTypes.ts';

export type DroppedAssetRouteKind = 'model3d' | 'image_forge' | 'external_standard' | 'audio' | 'unsupported';

const MODEL3D_EXTS = new Set(['.glb', '.bbmodel']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const STANDARD_EXTS = new Set(['.ase', '.aseprite', '.ldtk', '.tmj', '.json', '.zip']);
const AUDIO_EXTS = new Set(['.opus', '.mp3', '.ogg', '.m4a', '.wav']);

function getFileExt(name: string): string {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf('.');
  return dot >= 0 ? lower.slice(dot) : '';
}

/**
 * Classifies a dropped file batch by extension priority:
 * 3D models -> external standard maps/sheets/zips (incl. companion PNGs) -> Pixel Forge images -> Audio.
 */
export function classifyDroppedFileNames(names: readonly string[]): DroppedAssetRouteKind {
  const exts = names.map(getFileExt);
  if (exts.some((ext) => MODEL3D_EXTS.has(ext))) return 'model3d';
  if (exts.some((ext) => STANDARD_EXTS.has(ext))) return 'external_standard';
  if (exts.some((ext) => IMAGE_EXTS.has(ext))) return 'image_forge';
  if (exts.some((ext) => AUDIO_EXTS.has(ext))) return 'audio';
  return 'unsupported';
}

/**
 * Builds a `spawn_entity` command placing a `mesh3d` + `spatial3d` entity at the active room or viewport center.
 */
export function buildSpawnModel3DCommand(
  proj: EcsProjectV2,
  activeRoomId: string | null,
  modelId: string,
  modelName?: string,
): { entityId: string; command: EcsStudioCommand } {
  const roomId = activeRoomId ?? proj.worldMap?.startRoomId;
  const room = roomId ? proj.worldMap?.rooms.find((r) => r.id === roomId) : undefined;
  const ts = proj.worldMap?.tileSize ?? 32;
  const x = room ? Math.round(room.cols * ts * 0.5) : Math.round(proj.viewport.width * 0.5);
  const y = room ? Math.round(room.rows * ts * 0.5) : Math.round(proj.viewport.height * 0.5);
  const label = modelName ?? proj.models3d?.[modelId]?.name ?? modelId;
  const entityId = `model_${sanitizeInteropId(modelId, 'mesh')}_${(Date.now() % 10000).toString(36)}`;
  return {
    entityId,
    command: {
      type: 'spawn_entity',
      entity: {
        id: entityId,
        name: label,
        ...(roomId ? { roomId } : {}),
        components: {
          transform: { x, y, w: 32, h: 32 },
          sprite: { sprite: 'hero', alpha: 1 },
          spatial3d: { z: 0, height: 32, dimensionMask: 3 },
          mesh3d: { modelId, castShadow: true },
        },
      },
    },
  };
}

export interface EcsWorkbenchDropRouterDeps {
  dropTargetEl: HTMLElement;
  overlayHostEl: HTMLElement;
  isActive: () => boolean;
  getProject: () => EcsProjectV2;
  getActiveRoomId: () => string | null;
  getDefaultSprite: () => SpriteId;
  onCommitBatch: (cmds: EcsStudioCommand[], summary: string, selectEntityId?: string) => void;
  onOpenExternalImport: (files: readonly File[], tab: 'standard' | 'forge') => void;
  onOpenAudioBank: (notice: string) => void;
  onStatus: (msg: string) => void;
}

/**
 * Global drag-and-drop router for Workstation 2.0:
 * shows a pixel-styled drop overlay over the center viewport and routes dropped files
 * into the same DOM-free Asset Factory convergence funnel as MCP/AgentBridge.
 */
export class EcsWorkbenchDropRouter {
  public readonly overlayEl: HTMLDivElement;
  private readonly ac = new AbortController();
  private readonly deps: EcsWorkbenchDropRouterDeps;
  private dragDepth = 0;

  constructor(deps: EcsWorkbenchDropRouterDeps) {
    this.deps = deps;
    const { signal } = this.ac;

    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'p7-drop-overlay';
    this.overlayEl.dataset.testid = 'workbench-drop-overlay';
    this.overlayEl.hidden = true;

    const card = document.createElement('div');
    card.className = 'p7-drop-overlay-card';

    const title = document.createElement('div');
    title.className = 'p7-drop-overlay-title';
    title.textContent = '放開以匯入外部資產至 Pixer 工作站';

    const sub = document.createElement('div');
    sub.className = 'p7-drop-overlay-sub p7-mono';
    sub.textContent = '.glb / .bbmodel · .png / .jpg / .webp · .ase / .ldtk / .tmj / .zip · .opus / .mp3';

    const hint = document.createElement('div');
    hint.className = 'p7-drop-overlay-hint';
    hint.textContent = '3D 模型自動原子匯入並生成於視口中心 · 圖片導入 Pixel Forge · 關卡/精靈表自動解析';

    card.append(title, sub, hint);
    this.overlayEl.appendChild(card);
    deps.overlayHostEl.appendChild(this.overlayEl);

    const target = deps.dropTargetEl;

    target.addEventListener(
      'dragenter',
      (e) => {
        if (!this.isFileDragEvent(e) || !this.deps.isActive()) return;
        e.preventDefault();
        e.stopPropagation();
        this.dragDepth++;
        this.setOverlayVisible(true);
      },
      { signal },
    );

    target.addEventListener(
      'dragover',
      (e) => {
        if (!this.isFileDragEvent(e) || !this.deps.isActive()) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        this.setOverlayVisible(true);
      },
      { signal },
    );

    target.addEventListener(
      'dragleave',
      (e) => {
        if (!this.deps.isActive()) {
          this.resetDragState();
          return;
        }
        e.stopPropagation();
        this.dragDepth = Math.max(0, this.dragDepth - 1);
        if (this.dragDepth === 0) {
          this.setOverlayVisible(false);
        }
      },
      { signal },
    );

    target.addEventListener(
      'drop',
      (e) => {
        if (!this.deps.isActive()) {
          this.resetDragState();
          return;
        }
        this.resetDragState();
        const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
        if (files.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        void this.routeDroppedFiles(files);
      },
      { signal },
    );

    window.addEventListener('blur', () => this.resetDragState(), { signal });
  }

  private isFileDragEvent(e: DragEvent): boolean {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    for (let i = 0; i < types.length; i++) {
      if (types[i] === 'Files') return true;
    }
    return false;
  }

  private setOverlayVisible(visible: boolean): void {
    this.overlayEl.hidden = !visible;
    this.overlayEl.classList.toggle('is-active', visible);
  }

  private resetDragState(): void {
    this.dragDepth = 0;
    this.setOverlayVisible(false);
  }

  public async routeDroppedFiles(files: readonly File[]): Promise<void> {
    if (files.length === 0) return;
    const route = classifyDroppedFileNames(files.map((f) => f.name));

    if (route === 'model3d') {
      const modelFile = files.find((f) => MODEL3D_EXTS.has(getFileExt(f.name))) ?? files[0];
      await this.handleDroppedModel3D(modelFile);
      return;
    }

    if (route === 'image_forge') {
      this.deps.onOpenExternalImport(files, 'forge');
      return;
    }

    if (route === 'external_standard') {
      this.deps.onOpenExternalImport(files, 'standard');
      return;
    }

    if (route === 'audio') {
      const names = files.map((f) => f.name).join('、');
      const notice =
        `音訊檔（${names}）須託管於 https:// 或 Cloudflare R2 URL 後貼入音訊庫（零程序化合成器，本機 Blob 無法跨工作階段持久化）。`;
      this.deps.onStatus(notice);
      this.deps.onOpenAudioBank(notice);
      return;
    }

    this.deps.onStatus(
      `未支援的拖曳檔案格式（${files[0].name}），支援 .glb/.bbmodel/.png/.jpg/.webp/.ase/.ldtk/.tmj/.json/.zip/.opus/.mp3`,
    );
  }

  private async handleDroppedModel3D(file: File): Promise<void> {
    const ext = getFileExt(file.name);
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'dropped_model';
    const modelId = sanitizeInteropId(baseName, ext === '.glb' ? 'glb_model' : 'bbmodel_prop');
    try {
      const cmds: EcsStudioCommand[] = [];
      let committedModel: EcsModel3DDef;
      let texInfo = '';

      if (ext === '.glb') {
        const { parseGlbToModel3D } = await import('../core/interop/GlbImporter.ts');
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = parseGlbToModel3D(bytes, { modelId, name: baseName, targetHeightPx: 32 });
        if (res.extractedSprite) {
          cmds.push({ type: 'upsert_custom_sprite', sprite: res.extractedSprite });
          texInfo = ` · 含內嵌貼圖 ${res.extractedSprite.id}`;
        } else if (res.model.rawMesh && !res.model.rawMesh.spriteId) {
          res.model.rawMesh.spriteId = this.deps.getDefaultSprite();
        }
        committedModel = res.model as EcsModel3DDef;
      } else {
        const { parseBbmodelToModel3D } = await import('../core/interop/BbmodelImporter.ts');
        const res = parseBbmodelToModel3D(await file.text(), {
          modelId,
          name: baseName,
          defaultSpriteId: this.deps.getDefaultSprite(),
        });
        committedModel = res.model as EcsModel3DDef;
      }

      cmds.push({ type: 'upsert_model_3d', model: committedModel });
      const spawned = buildSpawnModel3DCommand(
        this.deps.getProject(),
        this.deps.getActiveRoomId(),
        committedModel.id,
        committedModel.name,
      );
      cmds.push(spawned.command);

      this.deps.onCommitBatch(cmds, `拖曳匯入 3D 模型「${committedModel.name}」${texInfo}`, spawned.entityId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.deps.onStatus(`3D 模型拖曳匯入失敗（${file.name}）：${msg}`);
    }
  }

  public destroy(): void {
    this.resetDragState();
    this.ac.abort();
    this.overlayEl.remove();
  }
}
