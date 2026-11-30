import type { TextureAtlas } from '../assets/TextureAtlas.ts';
import type { PixelAtelierWorkbenchAgentApi } from '../core/ai/AgentBridge.ts';
import { analyzeWorldMapReachability } from '../core/ai/EcsSpatialOracle.ts';
import { EcsCartridgeRuntime } from '../core/ecs/EcsCartridgeRuntime.ts';
import { DEFAULT_CC0_AUDIO_MANIFEST } from '../core/ecs/EcsAudioSchema.ts';
import { syncProjectCustomSpritesToAtlas } from '../core/ecs/EcsCustomSpriteCompiler.ts';
import type { EcsPrefabDef, EcsProjectV2 } from '../core/ecs/EcsProjectSchema.ts';
import type { EcsStudioCommand, EcsStudioSession } from '../core/ecs/EcsStudioSession.ts';
import type { EcsMapLayerName } from '../core/ecs/EcsTilemapTypes.ts';
import { GpuEngine } from '../core/gpu/GpuEngine.ts';
import {
  buildInteropStudioCommands,
  type InteropCommitOptions,
  type InteropImportResult,
} from '../core/interop/index.ts';
import type { EngineHost } from '../core/runtime/EngineHost.ts';
import {
  createDefaultMapDesignerState,
  renderMapDesignerPane,
  type MapDesignerState,
} from './EcsMapDesignerPanel.ts';
import { createWorkbenchAgentApi } from './EcsWorkbenchAgentAdapter.ts';
import { renderAtlasPanel } from './EcsWorkbenchAtlasPanel.ts';
import {
  BUILTIN_ECS_PROJECTS,
  COMPONENT_CATALOG,
  HD_SPRITE_OPTIONS,
  collectProjectSpriteOptions,
  createWorkbenchSliderRow,
  runWorkbenchSpatialDiagnostics,
  type WorkbenchDiagReport,
} from './EcsWorkbenchCatalog.ts';
import {
  buildEntityInspectorSections,
  buildMultiSelectInspectorSection,
} from './EcsWorkbenchEntityInspector.ts';
import { renderHierarchyPane, renderPrefabsPane } from './EcsWorkbenchHierarchyPanels.ts';
import { EcsWorkbenchLiveMutator } from './EcsWorkbenchLiveMutator.ts';
import { EcsWorkbenchMapCanvasController } from './EcsWorkbenchMapCanvasController.ts';
import { EcsWorkbenchOverlays } from './EcsWorkbenchOverlays.ts';
import { renderPrefabInspectorPanel } from './EcsWorkbenchPrefabInspector.ts';
import {
  LEFT_PANE_DEFAULT_W,
  RIGHT_PANE_DEFAULT_W,
  applyWorkbenchPaneLayout,
  clampWorkbenchPaneWidth,
  loadWorkbenchPreferences,
  saveWorkbenchPreferences,
  type WorkbenchPreferences,
  type WorkbenchSnapStep,
} from './EcsWorkbenchPreferences.ts';
import { EcsWorkbenchPreviewRuntime } from './EcsWorkbenchPreviewRuntime.ts';
import { buildDiagReportBox, buildSceneAndHistorySections } from './EcsWorkbenchSceneInspector.ts';
import {
  buildEcsWorkbenchShell,
  type EcsWorkbenchShellRefs,
  type WorkbenchCenterMode,
  type WorkbenchLeftTab,
} from './EcsWorkbenchShellBuilder.ts';
import { buildSpawnModel3DCommand, EcsWorkbenchDropRouter } from './EcsWorkbenchDropRouter.ts';
import { EcsWorkbenchViewportHud } from './EcsWorkbenchViewportHud.ts';
import { EcsWorldRulesInspectorPanel } from './EcsWorldRulesInspectorPanel.ts';
import type { CloudPublishModalView } from './CloudPublishModalView.ts';
import type { EcsWorkbenchAssetSpecPanel } from './EcsWorkbenchAssetSpecPanel.ts';
import type { EcsWorkbenchAudioBankPanel } from './EcsWorkbenchAudioBankPanel.ts';
import type { EventGraphEditorView } from './EventGraphEditorView.ts';
import type { ExternalImportModalView } from './ExternalImportModalView.ts';
import type { ModelAtelierModalView } from './ModelAtelierModalView.ts';

export interface EcsWorkbenchCallbacks {
  onLaunchInArcade: (proj: EcsProjectV2) => void;
  onOpenClassicWorkshop: () => void;
  onOpenSpriteAtelierForTile?: (layer: EcsMapLayerName) => void;
  onAtlasMutated: () => void;
}

/**
 * Pixer True ECS Workstation Coordinator Shell:
 * orchestrates session state, lazy preview GPU lifecycle, panel rendering, and lazy modal imports
 * while delegating preview/playtest/cutscene runtime to `EcsWorkbenchPreviewRuntime`.
 */
export class EcsWorkbenchView {
  public readonly element: HTMLElement;
  private readonly ac = new AbortController();
  private readonly host: EngineHost;
  private readonly atlas: TextureAtlas;
  private readonly session: EcsStudioSession;
  private readonly callbacks: EcsWorkbenchCallbacks;
  private readonly unsubSession: () => void;

  private readonly dom: EcsWorkbenchShellRefs;
  private readonly previewGpu: GpuEngine;
  private readonly runtime: EcsCartridgeRuntime;
  private readonly previewRuntime: EcsWorkbenchPreviewRuntime;
  private readonly liveMutator: EcsWorkbenchLiveMutator;
  private readonly mapCanvasCtrl: EcsWorkbenchMapCanvasController;
  private readonly modalPortalEl: HTMLDivElement;
  private readonly viewportHud: EcsWorkbenchViewportHud;
  private readonly workbenchOverlays: EcsWorkbenchOverlays;
  private readonly dropRouter: EcsWorkbenchDropRouter;
  private readonly eventGraphSlotEl: HTMLDivElement;
  private eventGraphView: EventGraphEditorView | null = null;
  private eventGraphLoadPromise: Promise<EventGraphEditorView | null> | null = null;
  private externalImportModal: ExternalImportModalView | null = null;
  private externalImportLoadPromise: Promise<ExternalImportModalView> | null = null;
  private cloudPublishModal: CloudPublishModalView | null = null;
  private cloudPublishLoadPromise: Promise<CloudPublishModalView | null> | null = null;
  private modelAtelierModal: ModelAtelierModalView | null = null;
  private modelAtelierLoadPromise: Promise<ModelAtelierModalView | null> | null = null;
  private audioBankPanel: EcsWorkbenchAudioBankPanel | null = null;
  private audioBankLoadPromise: Promise<EcsWorkbenchAudioBankPanel | null> | null = null;
  private assetSpecPanel: EcsWorkbenchAssetSpecPanel | null = null;
  private assetSpecLoadPromise: Promise<EcsWorkbenchAssetSpecPanel | null> | null = null;
  private readonly worldRulesPanel: EcsWorldRulesInspectorPanel;
  private readonly agentWorkbenchApi: PixelAtelierWorkbenchAgentApi;
  private prefs: WorkbenchPreferences;
  private lastAudioManifestJson = '';

  private leftTab: WorkbenchLeftTab = 'map';
  private centerMode: WorkbenchCenterMode = 'viewport';
  private selectedEntityIds: string[] = [];
  private selectedEntityId: string | null = null;
  private selectedPrefabId: string | null = null;
  private filterQuery = '';
  private prefabFilterQuery = '';
  private visible = false;
  private previewGpuInitialized = false;
  private destroyed = false;
  private syncedCustomSpriteIds = new Set<string>();
  private lastLoadedProjectId: string;
  private readonly mapState: MapDesignerState = createDefaultMapDesignerState();
  private lastDiagReport: WorkbenchDiagReport | null = null;

  constructor(
    host: EngineHost,
    atlas: TextureAtlas,
    session: EcsStudioSession,
    callbacks: EcsWorkbenchCallbacks,
  ) {
    this.host = host;
    this.atlas = atlas;
    this.session = session;
    this.callbacks = callbacks;

    const initialProj = session.getProject();
    this.syncedCustomSpriteIds = syncProjectCustomSpritesToAtlas(this.atlas, initialProj, this.syncedCustomSpriteIds);
    this.syncProjectAudioManifest(initialProj, true);
    this.lastLoadedProjectId = initialProj.meta.id;
    this.selectedEntityId = initialProj.entities[0]?.id ?? null;
    this.selectedEntityIds = this.selectedEntityId ? [this.selectedEntityId] : [];
    this.leftTab = initialProj.worldMap ? 'map' : 'hierarchy';
    const initialSimRunning = !initialProj.worldMap;
    this.runtime = new EcsCartridgeRuntime(initialProj);

    this.prefs = loadWorkbenchPreferences();
    this.mapState.snapStep = this.prefs.snapStep;
    this.mapState.sliceCutawayMode = this.prefs.sliceCutawayMode;
    this.modalPortalEl = document.createElement('div');
    this.modalPortalEl.className = 'p7-modal-portal';
    if (typeof document !== 'undefined' && document.body) {
      document.body.appendChild(this.modalPortalEl);
    }

    this.eventGraphSlotEl = document.createElement('div');
    this.eventGraphSlotEl.className = 'p7-eg-root panel-hidden';
    this.worldRulesPanel = new EcsWorldRulesInspectorPanel({
      onFocusRoom: (roomId) => this.previewRuntime.switchActiveRoom(roomId),
      getSpriteOptions: (proj) => collectProjectSpriteOptions(proj),
    });

    const { signal } = this.ac;
    this.dom = buildEcsWorkbenchShell({
      initialProject: initialProj,
      initialLeftTab: this.leftTab,
      initialPlayPauseLabel: initialProj.worldMap ? '開始試玩' : '暫停模擬',
      eventGraphEl: this.eventGraphSlotEl,
      signal,
      onOpenExternalImport: () => { void this.openExternalImportModal(); },
      onOpenModelAtelier: () => { void this.openModelAtelierModal(); },
      onOpenAudioBank: () => { void this.openAudioBankModal(); },
      onOpenAssetSpec: () => { void this.openAssetSpecModal(); },
      onOpenClassicWorkshop: () => this.callbacks.onOpenClassicWorkshop(),
      onSelectBuiltinProject: (project) => {
        this.lastDiagReport = null;
        this.selectedPrefabId = null;
        this.session.dispatch({ type: 'load_project', project });
      },
      onSelectLeftTab: (tab) => this.setLeftTab(tab),
      onSelectViewportPreset: (preset) => { this.session.dispatch({ type: 'set_viewport', preset }); },
      onTogglePlayPause: () => this.previewRuntime.setSimRunning(!this.previewRuntime.isSimRunning()),
      onStepFrame: () => this.previewRuntime.stepSingleFrame(),
      onResetRuntime: () => this.previewRuntime.resetRuntime(),
      onToggleDebugOverlay: () => this.previewRuntime.toggleDebugOverlay(),
      onUndo: () => this.session.undo(),
      onRedo: () => this.session.redo(),
      onRunDiagnostics: () => {
        this.lastDiagReport = runWorkbenchSpatialDiagnostics(this.session);
        this.renderRightPanel();
      },
      onOpenCloudPublish: () => { void this.openCloudPublishModal(); },
      onOpenCommandPalette: () => this.workbenchOverlays.openCommandPalette(),
      onOpenShortcuts: () => this.workbenchOverlays.openShortcuts(),
      onToggleLeftPane: () => this.togglePaneCollapsed('left'),
      onToggleRightPane: () => this.togglePaneCollapsed('right'),
      getPaneWidth: (side) => (side === 'left' ? this.prefs.leftWidth : this.prefs.rightWidth),
      onResizePane: (side, widthPx, commit) => this.resizePane(side, widthPx, commit),
      onResetPaneWidth: (side) =>
        this.resizePane(side, side === 'left' ? LEFT_PANE_DEFAULT_W : RIGHT_PANE_DEFAULT_W, true),
      onSelectCenterMode: (mode) => this.setCenterMode(mode),
      onSwitchRoom: (roomId) => this.previewRuntime.switchActiveRoom(roomId),
      onHitActionA: () => {
        this.host.unlockAudio();
        if (this.session.getProject().worldMap && !this.previewRuntime.isSimRunning()) {
          this.previewRuntime.setSimRunning(true);
        }
        this.previewRuntime.pulseAction(4);
      },
      onHitActionB: () => {
        this.host.unlockAudio();
        if (this.session.getProject().worldMap && !this.previewRuntime.isSimRunning()) {
          this.previewRuntime.setSimRunning(true);
        }
        this.previewRuntime.pulseJump(4);
      },
      onShiftRealm: () => {
        this.host.unlockAudio();
        this.previewRuntime.pulseShift(2);
      },
      onLaunchArcade: () => this.callbacks.onLaunchInArcade(this.session.getProject()),
      onSelectProjection: (mode) => { this.session.dispatch({ type: 'set_projection', patch: { mode } }); },
      onSelectDimensionMask: (mask) => {
        this.runtime.setActiveDimensionMask(mask);
        this.session.dispatch({ type: 'set_projection', patch: { activeDimensionMask: mask } });
        this.previewRuntime.markDirty();
      },
      onSelectCamera3DView: (view) => this.previewRuntime.selectCamera3DView(view),
      onToggleAxisGizmo3d: () => {
        const cur = Boolean(this.session.getProject().projection?.showAxisGizmo3d);
        this.session.dispatch({ type: 'set_camera_3d_pose', showAxisGizmo3d: !cur });
      },
      onToggleOrthoGrid3d: () => {
        const cur = Boolean(this.session.getProject().projection?.showOrthoGrid3d);
        this.session.dispatch({ type: 'set_camera_3d_pose', showOrthoGrid3d: !cur });
      },
      onToggleShadowMap3d: () => {
        const cur = this.session.getProject().projection?.shadowMapEnabled !== false;
        this.session.dispatch({ type: 'set_camera_3d_pose', shadowMapEnabled: !cur });
      },
    });
    this.element = this.dom.rootEl;
    this.applyPaneLayout();

    // Dedicated preview GPU engine bound to shared TextureAtlas (lazy-initialized on first show)
    this.previewGpu = new GpuEngine(
      this.dom.previewCanvas,
      (_kind, nextCanvas) => {
        if (nextCanvas) {
          this.dom.previewCanvas = nextCanvas;
        }
        this.previewRuntime?.markDirty();
      },
      this.atlas,
    );

    this.previewRuntime = new EcsWorkbenchPreviewRuntime(
      {
        host: this.host,
        atlas: this.atlas,
        session: this.session,
        runtime: this.runtime,
        previewGpu: this.previewGpu,
        dom: this.dom,
        mapState: this.mapState,
        getMapCanvasCtrl: () => this.mapCanvasCtrl,
        getEventGraphView: () => this.eventGraphView,
        getSelectedEntityIds: () => this.selectedEntityIds,
        onSelectionChange: (ids) => this.setSelectedEntityIds(ids),
        isVisible: () => this.visible,
        isModalOpen: () => this.isAnyModalOpen(),
        getCenterMode: () => this.centerMode,
        setCenterMode: (mode) => this.setCenterMode(mode),
        onToolShortcutMutated: () => {
          this.viewportHud?.sync();
          this.renderLeftPanel();
        },
        onRequestFullPanelRender: () => this.renderAllPanels(),
        onDiagReportReady: (report) => {
          this.lastDiagReport = report;
          this.renderRightPanel();
        },
        onOpenCommandPalette: () => this.workbenchOverlays?.openCommandPalette(),
        onOpenShortcuts: () => this.workbenchOverlays?.openShortcuts(),
        onToggleSidePanes: () => this.toggleBothSidePanes(),
        onViewportHudSync: () => this.viewportHud?.sync(),
      },
      initialSimRunning,
    );

    this.liveMutator = new EcsWorkbenchLiveMutator(this.runtime, () => {
      this.previewRuntime.markDirty();
      this.previewRuntime.renderPreviewNow();
    });

    this.mapCanvasCtrl = new EcsWorkbenchMapCanvasController({
      canvas: this.dom.mapOverlayCanvas,
      session: this.session,
      runtime: this.runtime,
      previewGpu: this.previewGpu,
      mapState: this.mapState,
      liveMutator: this.liveMutator,
      getSelectedEntityId: () => this.selectedEntityId,
      getSelectedEntityIds: () => this.selectedEntityIds,
      onSelectionChange: (ids) => this.setSelectedEntityIds(ids),
      onToggleQuadSingleView: (view) => {
        const proj = this.session.getProject();
        if (proj.projection?.quadView) {
          this.session.dispatch(
            view === 'quad'
              ? { type: 'set_camera_3d_pose', quadView: false }
              : { type: 'set_camera_3d_pose', cameraProjection3d: view, quadView: false },
          );
        } else {
          this.session.dispatch({ type: 'set_camera_3d_pose', quadView: true });
        }
      },
      onSliceCutawaySync: () => {
        this.previewRuntime.syncEditorSliceCutaway();
        this.previewRuntime.renderPreviewNow();
      },
      isEditingActive: () => this.previewRuntime.isMapEditingActive(),
      onToolStateMutated: () => {
        this.viewportHud.sync();
        this.renderLeftPanel();
      },
      onEntityStamped: (entityId) => this.setSelectedEntityIds([entityId]),
      onPreviewDirty: () => {
        this.previewRuntime.markDirty();
      },
    });

    this.viewportHud = new EcsWorkbenchViewportHud({
      mapState: this.mapState,
      isVisible: () => this.previewRuntime.isMapEditingActive(),
      getZoom: () => this.runtime.getWorldMapController().getEditorZoom(),
      onToolOrLayerChanged: () => {
        this.mapCanvasCtrl.syncInteractivity();
        this.renderLeftPanel();
        this.previewRuntime.markDirty();
        this.previewRuntime.renderPreviewNow();
      },
      onSnapChanged: (snapStep) => {
        this.prefs = saveWorkbenchPreferences({ snapStep });
        this.renderLeftPanel();
        this.mapCanvasCtrl.renderOverlay();
      },
      onSliceChanged: (cutawayMode) => {
        if (cutawayMode) this.prefs = saveWorkbenchPreferences({ sliceCutawayMode: cutawayMode });
        this.previewRuntime.syncEditorSliceCutaway();
        this.renderLeftPanel();
        this.previewRuntime.renderPreviewNow();
      },
      onResetCamera: () => this.previewRuntime.resetEditorCamera(),
      onOpenCommandPalette: () => this.workbenchOverlays.openCommandPalette(),
      onOpenShortcuts: () => this.workbenchOverlays.openShortcuts(),
    });
    this.dom.canvasFrameEl.appendChild(this.viewportHud.element);

    this.workbenchOverlays = new EcsWorkbenchOverlays({
      getProject: () => this.session.getProject(),
      getActiveRoomId: () => this.runtime.getActiveRoomId(),
      isSimRunning: () => this.previewRuntime.isSimRunning(),
      onSwitchRoom: (roomId) => this.previewRuntime.switchActiveRoom(roomId),
      onSelectAndFocusEntity: (entityId, roomId) => {
        if (roomId && this.session.getProject().worldMap && this.runtime.getActiveRoomId() !== roomId) {
          this.previewRuntime.switchActiveRoom(roomId);
        }
        this.setSelectedEntityIds([entityId]);
        this.previewRuntime.focusEntities([entityId]);
      },
      onSelectPrefab: (prefabId) => { this.selectedPrefabId = prefabId; this.setLeftTab('prefabs'); this.renderAllPanels(); },
      onLoadBuiltinProject: (project) => {
        this.lastDiagReport = null;
        this.selectedPrefabId = null;
        this.session.dispatch({ type: 'load_project', project });
      },
      onToggleQuadView: () => this.previewRuntime.selectCamera3DView('quad'),
      onOpenModelAtelier: () => { void this.openModelAtelierModal(); },
      onOpenAudioBank: () => { void this.openAudioBankModal(); },
      onOpenAssetSpec: () => { void this.openAssetSpecModal(); },
      onOpenClassicWorkshop: () => this.callbacks.onOpenClassicWorkshop(),
      onTogglePlayPause: () => this.previewRuntime.setSimRunning(!this.previewRuntime.isSimRunning()),
      onToggleSidePanes: () => this.toggleBothSidePanes(),
      onResetCamera: () => this.previewRuntime.resetEditorCamera(),
      onRunDiagnostics: () => { this.lastDiagReport = runWorkbenchSpatialDiagnostics(this.session); this.renderRightPanel(); },
    });
    this.modalPortalEl.appendChild(this.workbenchOverlays.element);

    this.dropRouter = new EcsWorkbenchDropRouter({
      dropTargetEl: this.dom.rootEl,
      overlayHostEl: this.dom.centerPaneEl,
      isActive: () => this.visible && !this.destroyed && !this.isAnyModalOpen(),
      getProject: () => this.session.getProject(),
      getActiveRoomId: () => this.runtime.getActiveRoomId(),
      getDefaultSprite: () => collectProjectSpriteOptions(this.session.getProject())[0]?.id ?? 'brick',
      onCommitBatch: (cmds, summary, selectEntityId) =>
        this.handleAtomicAssetCommands(cmds, summary, undefined, selectEntityId),
      onOpenExternalImport: (files, tab) => { void this.openExternalImportModal(files, tab); },
      onOpenAudioBank: (notice) => { void this.openAudioBankModal(notice); },
      onStatus: (msg) => { this.dom.statusLeftEl.textContent = msg; },
    });

    this.agentWorkbenchApi = createWorkbenchAgentApi({
      session: this.session,
      runtime: this.runtime,
      mapState: this.mapState,
      previewRuntime: this.previewRuntime,
      mapCanvasCtrl: this.mapCanvasCtrl,
      getPreviewCanvas: () => this.dom.previewCanvas,
      isDestroyed: () => this.destroyed,
      getSelectedEntityIds: () => this.selectedEntityIds,
      setSelectedEntityIds: (ids) => this.setSelectedEntityIds(ids),
      onRefreshUi: () => this.renderAllPanels(),
    });

    this.previewRuntime.bindKeyboardShortcuts(signal);

    this.unsubSession = this.session.onChange((proj) => {
      const sameProject = proj.meta.id === this.lastLoadedProjectId;
      this.lastLoadedProjectId = proj.meta.id;
      this.syncProjectCustomSprites(proj);
      this.syncProjectAudioManifest(proj, !sameProject);
      this.runtime.reloadProject(proj, sameProject);
      let emptySelectionNotice: string | null = null;
      if (!sameProject) {
        this.setLeftTab(proj.worldMap ? 'map' : 'hierarchy');
        const customGround = proj.worldMap?.tileDefs?.find((t) => t.layer === 'ground');
        if (customGround) {
          this.mapState.layer = 'ground';
          this.mapState.editLayer = 'ground';
          this.mapState.selectedTileId = customGround.id;
          this.mapState.tool = 'brush';
          this.mapState.selectedStampPrefabId = null;
        }
        const firstId = proj.entities[0]?.id ?? null;
        this.selectedEntityIds = firstId ? [firstId] : [];
      } else if (this.selectedEntityIds.length > 0) {
        const validSet = new Set(proj.entities.map((e) => e.id));
        this.selectedEntityIds = this.selectedEntityIds.filter((id) => validSet.has(id));
        if (this.selectedEntityIds.length === 0) {
          const activeRoomId = this.runtime.getActiveRoomId();
          const roomEntities = proj.worldMap && activeRoomId
            ? proj.entities.filter((e) => !e.roomId || e.roomId === activeRoomId)
            : proj.entities;
          const fallback =
            roomEntities.find((e) => e.components?.tag === 'player' || e.components?.tag === 'hero' || e.id.includes('hero')) ??
            roomEntities[0] ?? proj.entities[0] ?? null;
          if (fallback) this.selectedEntityIds = [fallback.id];
          else emptySelectionNotice = '原選取實體已復原移除，目前場景無可選取實體';
        }
      }
      this.selectedEntityId = this.selectedEntityIds[this.selectedEntityIds.length - 1] ?? null;
      this.previewRuntime.syncSimStateForProjectLoad(proj, sameProject);
      if (this.selectedPrefabId && !proj.prefabs[this.selectedPrefabId]) this.selectedPrefabId = null;
      this.previewRuntime.markDirty();
      this.previewRuntime.renderPreviewNow();
      this.renderAllPanels();
      if (emptySelectionNotice) this.dom.statusLeftEl.textContent = emptySelectionNotice;
    });

    this.renderAllPanels();
  }

  private applyPaneLayout(): void {
    applyWorkbenchPaneLayout(this.dom.rootEl, this.dom.toggleLeftPaneBtn, this.dom.toggleRightPaneBtn, this.prefs);
  }

  private resizePane(side: 'left' | 'right', rawWidth: number, commit: boolean): void {
    const clamped = clampWorkbenchPaneWidth(side, rawWidth);
    const patch = side === 'left'
      ? { leftWidth: clamped, leftCollapsed: false }
      : { rightWidth: clamped, rightCollapsed: false };
    this.prefs = commit ? saveWorkbenchPreferences(patch) : { ...this.prefs, ...patch };
    this.applyPaneLayout();
  }

  private togglePaneCollapsed(side: 'left' | 'right'): void {
    this.prefs = saveWorkbenchPreferences(
      side === 'left' ? { leftCollapsed: !this.prefs.leftCollapsed } : { rightCollapsed: !this.prefs.rightCollapsed },
    );
    this.applyPaneLayout();
  }

  private toggleBothSidePanes(): void {
    const nextCollapsed = !(this.prefs.leftCollapsed && this.prefs.rightCollapsed);
    this.prefs = saveWorkbenchPreferences({ leftCollapsed: nextCollapsed, rightCollapsed: nextCollapsed });
    this.applyPaneLayout();
  }

  public getAgentWorkbenchApi(): PixelAtelierWorkbenchAgentApi {
    return this.agentWorkbenchApi;
  }

  private setSelectedEntityIds(ids: readonly string[]): void {
    const validSet = new Set(this.session.getProject().entities.map((e) => e.id));
    const next: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (validSet.has(id) && !seen.has(id)) {
        seen.add(id);
        next.push(id);
      }
    }
    this.selectedEntityIds = next;
    this.selectedEntityId = next.length > 0 ? next[next.length - 1] : null;
    if (next.length > 0) this.selectedPrefabId = null;
    this.previewRuntime.markDirty();
    this.mapCanvasCtrl.renderOverlay();
    this.renderAllPanels();
  }

  private isAnyModalOpen(): boolean {
    return Boolean(
      this.workbenchOverlays?.isOpen() ||
        this.externalImportModal?.isOpen() ||
        this.cloudPublishModal?.isOpen() ||
        this.modelAtelierModal?.isOpen() ||
        this.audioBankPanel?.isOpen() || this.assetSpecPanel?.isOpen(),
    );
  }

  private syncProjectAudioManifest(proj: EcsProjectV2, force = false): void {
    const key = JSON.stringify(proj.audioManifest ?? null);
    if (force || key !== this.lastAudioManifestJson) {
      this.lastAudioManifestJson = key;
      this.host.loadAudioManifest(proj.audioManifest ?? DEFAULT_CC0_AUDIO_MANIFEST);
    }
    if (this.audioBankPanel?.isOpen()) this.audioBankPanel.syncFromSession();
    if (this.assetSpecPanel?.isOpen()) this.assetSpecPanel.syncFromSession();
  }

  private syncProjectCustomSprites(proj: EcsProjectV2): void {
    this.syncedCustomSpriteIds = syncProjectCustomSpritesToAtlas(this.atlas, proj, this.syncedCustomSpriteIds);
    this.previewGpu.syncAtlasIfDirty();
    this.callbacks.onAtlasMutated();
  }

  public focusPublishedTile(layer: EcsMapLayerName, tileId: number): void {
    this.mapState.layer = layer;
    this.mapState.editLayer = layer;
    this.mapState.selectedTileId = tileId;
    this.mapState.tool = 'brush';
    this.mapState.selectedStampPrefabId = null;
    if (this.previewRuntime.isSimRunning()) this.previewRuntime.setSimRunning(false);
    this.setLeftTab('map');
    this.previewRuntime.markDirty();
    this.previewRuntime.renderPreviewNow();
    this.renderAllPanels();
  }

  public focusPublishedPrefab(prefabId: string): void {
    this.mapState.tool = 'stamp';
    this.mapState.selectedStampPrefabId = prefabId;
    this.selectedPrefabId = prefabId;
    if (this.previewRuntime.isSimRunning()) this.previewRuntime.setSimRunning(false);
    this.setLeftTab(this.session.getProject().worldMap ? 'map' : 'prefabs');
    this.previewRuntime.markDirty();
    this.previewRuntime.renderPreviewNow();
    this.renderAllPanels();
  }

  private ensurePreviewGpuInit(): void {
    if (this.previewGpuInitialized) return;
    this.previewGpuInitialized = true;
    void this.previewGpu.init().then(() => {
      if (this.destroyed) return;
      this.previewRuntime.syncViewportSize(this.session.getProject());
      this.previewGpu.syncAtlasToGpu();
      this.previewRuntime.markDirty();
      if (!this.visible) return;
      this.previewRuntime.renderPreviewNow();
      requestAnimationFrame(() => {
        if (this.destroyed || !this.visible) return;
        this.previewRuntime.markDirty();
        this.previewRuntime.renderPreviewNow();
      });
    });
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.element.classList.toggle('panel-hidden', !visible);
    if (!visible) return;
    this.previewRuntime.markDirty();
    this.ensurePreviewGpuInit();
    this.previewGpu.syncAtlasToGpu();
    this.renderAllPanels();
  }

  public isVisible(): boolean { return this.visible; }

  public setLeftTab(tab: WorkbenchLeftTab): void {
    this.leftTab = tab;
    this.dom.leftTabMapBtn.classList.toggle('is-active', tab === 'map');
    this.dom.leftTabRulesBtn.classList.toggle('is-active', tab === 'rules');
    this.dom.leftTabHierarchyBtn.classList.toggle('is-active', tab === 'hierarchy');
    this.dom.leftTabPrefabsBtn.classList.toggle('is-active', tab === 'prefabs');
    this.dom.leftTabAtlasBtn.classList.toggle('is-active', tab === 'atlas');
    this.renderLeftPanel();
  }

  private async ensureEventGraphView(): Promise<EventGraphEditorView | null> {
    if (this.destroyed) return null;
    if (this.eventGraphView) return this.eventGraphView;
    this.eventGraphLoadPromise ??= import('./EventGraphEditorView.ts')
      .then(({ EventGraphEditorView }) => {
        const view = new EventGraphEditorView(this.session);
        if (this.destroyed) { view.destroy(); return null; }
        this.eventGraphView = view;
        this.eventGraphSlotEl.appendChild(view.element);
        return view;
      })
      .finally(() => { this.eventGraphLoadPromise = null; });
    return this.eventGraphLoadPromise;
  }

  public setCenterMode(mode: WorkbenchCenterMode, focusScriptId?: string): void {
    this.centerMode = mode;
    this.dom.centerTabViewportBtn.classList.toggle('is-active', mode === 'viewport');
    this.dom.centerTabGraphBtn.classList.toggle('is-active', mode === 'event_graph');
    this.dom.viewportStageEl.classList.toggle('panel-hidden', mode !== 'viewport');
    this.eventGraphSlotEl.classList.toggle('panel-hidden', mode !== 'event_graph');
    this.viewportHud.sync();
    if (mode === 'viewport') {
      this.previewRuntime.markDirty();
    } else if (this.eventGraphView) {
      this.eventGraphView.syncProject(this.session.getProject(), focusScriptId);
      this.eventGraphView.updateLiveTrace(this.runtime.vm);
    } else {
      void this.ensureEventGraphView().then((view) => {
        if (!view || this.destroyed || this.centerMode !== 'event_graph') return;
        view.syncProject(this.session.getProject(), focusScriptId);
        view.updateLiveTrace(this.runtime.vm);
      });
    }
  }

  public getPreviewCanvas(): HTMLCanvasElement { return this.dom.previewCanvas; }

  public syncAtlasToPreview(): void {
    this.previewGpu.syncAtlasToGpu();
    this.previewRuntime.markDirty();
    if (this.leftTab === 'atlas') this.renderLeftPanel();
  }

  public tick(dt: number): void { this.previewRuntime.tick(dt); }

  private renderAllPanels(): void {
    const proj = this.session.getProject();
    if (BUILTIN_ECS_PROJECTS.some((p) => p.id === proj.meta.id)) {
      this.dom.projectSelectEl.value = proj.meta.id;
    }
    const isWorldMap = Boolean(proj.worldMap);
    const isRhythm = Boolean(proj.rhythmTrack?.enabled);
    this.dom.playPauseBtn.textContent = this.previewRuntime.getPlayPauseLabel();
    this.dom.hitABtn.textContent = isWorldMap
      ? '揮劍斬擊 [J]'
      : isRhythm
        ? '打擊上軌星拍 [A]'
        : '鉤索 / 動作 [A]';
    this.dom.hitBBtn.textContent = isWorldMap
      ? '翻滾衝刺 [Space]'
      : isRhythm
        ? '打擊下軌蒼拍 [B]'
        : '跳躍 [B]';
    this.dom.shiftRealmBtn.classList.toggle('panel-hidden', isWorldMap || !proj.projection?.allowDimensionShift);
    this.dom.dimensionSelectEl.classList.toggle('panel-hidden', isWorldMap);
    this.dom.roomQuickSelectEl.classList.toggle('panel-hidden', !isWorldMap);

    if (proj.worldMap) {
      const activeRoomId = this.runtime.getActiveRoomId() ?? proj.worldMap.startRoomId;
      this.dom.roomQuickSelectEl.textContent = '';
      for (const r of proj.worldMap.rooms) {
        const opt = document.createElement('option');
        opt.value = r.id;
        opt.textContent = r.name;
        this.dom.roomQuickSelectEl.appendChild(opt);
      }
      this.dom.roomQuickSelectEl.value = activeRoomId;
    }

    this.dom.projectionSelectEl.value = proj.projection?.mode ?? 'hd2d_iso';
    this.dom.dimensionSelectEl.value = String(proj.projection?.activeDimensionMask ?? 3);
    this.previewRuntime.syncSpatial3dBar(proj);
    this.dom.undoBtn.disabled = !this.session.canUndo();
    this.dom.redoBtn.disabled = !this.session.canRedo();
    this.mapCanvasCtrl.syncInteractivity();
    this.viewportHud.sync();
    this.eventGraphView?.syncProject(proj);
    this.renderLeftPanel();
    this.renderRightPanel();
    this.previewRuntime.updateStatusStrip();
  }

  private renderLeftPanel(): void {
    this.dom.leftContentEl.textContent = '';
    const proj = this.session.getProject();
    if (this.leftTab === 'map') {
      renderMapDesignerPane(this.dom.leftContentEl, proj, this.session, this.atlas, this.runtime.getActiveRoomId(), this.mapState, {
        onStateChange: () => {
          if (this.mapState.snapStep !== this.prefs.snapStep || this.mapState.sliceCutawayMode !== this.prefs.sliceCutawayMode) {
            this.prefs = saveWorkbenchPreferences({
              snapStep: this.mapState.snapStep as WorkbenchSnapStep,
              sliceCutawayMode: this.mapState.sliceCutawayMode,
            });
          }
          this.previewRuntime.syncEditorSliceCutaway();
          this.mapCanvasCtrl.syncInteractivity();
          this.viewportHud.sync();
          this.renderLeftPanel();
          this.previewRuntime.markDirty();
          this.previewRuntime.renderPreviewNow();
        },
        onSwitchRoom: (roomId) => this.previewRuntime.switchActiveRoom(roomId),
        onSelectEntity: (entityId) => this.setSelectedEntityIds([entityId]),
        onEnterEditMode: () => { if (this.previewRuntime.isSimRunning()) this.previewRuntime.setSimRunning(false); },
        onLiveTileDef: (tileDef) => {
          this.runtime.getWorldMapController().patchLiveTileDef(tileDef, this.runtime.world.globals);
          this.previewRuntime.markDirty();
          this.previewRuntime.renderPreviewNow();
        },
        onOpenSpriteAtelierForTile: () =>
          this.callbacks.onOpenSpriteAtelierForTile
            ? this.callbacks.onOpenSpriteAtelierForTile(this.mapState.layer)
            : this.callbacks.onOpenClassicWorkshop(),
        onOpenExternalImport: () => { void this.openExternalImportModal(); },
      });
    } else if (this.leftTab === 'rules') {
      this.worldRulesPanel.renderInto(this.dom.leftContentEl, proj, this.session, this.runtime.getActiveRoomId());
    } else if (this.leftTab === 'hierarchy') {
      renderHierarchyPane(
        this.dom.leftContentEl,
        proj,
        this.session,
        {
          selectedEntityId: this.selectedEntityId,
          selectedEntityIds: this.selectedEntityIds,
          selectedPrefabId: this.selectedPrefabId,
          filterQuery: this.filterQuery,
        },
        {
          onFilterChange: (q) => { this.filterQuery = q; },
          onInstantiatePrefab: (prefabId) => this.instantiatePrefabOntoViewport(prefabId),
          onSelectEntity: (entityId) => this.setSelectedEntityIds([entityId]),
          onToggleSelectEntity: (entityId) => {
            const next = this.selectedEntityIds.includes(entityId)
              ? this.selectedEntityIds.filter((id) => id !== entityId)
              : [...this.selectedEntityIds, entityId];
            this.setSelectedEntityIds(next);
          },
        },
      );
    } else if (this.leftTab === 'prefabs') {
      renderPrefabsPane(
        this.dom.leftContentEl,
        proj,
        this.session,
        { selectedEntityId: this.selectedEntityId, selectedPrefabId: this.selectedPrefabId, filterQuery: this.prefabFilterQuery },
        {
          onFilterChange: (q) => { this.prefabFilterQuery = q; },
          onSaveEntityAsPrefab: (entityId, customName) => this.saveEntityAsPrefabQuick(entityId, customName),
          onInstantiatePrefab: (prefabId) => this.instantiatePrefabOntoViewport(prefabId),
          onSelectPrefab: (prefabId) => { this.selectedPrefabId = prefabId; this.renderAllPanels(); },
        },
      );
    } else {
      renderAtlasPanel(this.dom.leftContentEl, this.atlas, this.session, {
        onOpenExternalImport: () => { void this.openExternalImportModal(); },
        onOpenSpriteAtelier: () =>
          this.callbacks.onOpenSpriteAtelierForTile
            ? this.callbacks.onOpenSpriteAtelierForTile(this.mapState.layer)
            : this.callbacks.onOpenClassicWorkshop(),
        onSyncAtlasAndRefresh: () => {
          this.previewGpu.syncAtlasToGpu();
          this.callbacks.onAtlasMutated();
          this.renderAllPanels();
        },
      });
    }
  }

  private saveEntityAsPrefabQuick(entityId: string, customName?: string): void {
    const proj = this.session.getProject();
    const ent = proj.entities.find((e) => e.id === entityId);
    if (!ent) return;
    const baseId = `${ent.id.replace(/[^a-zA-Z0-9_-]/g, '_')}_tpl`;
    let pid = baseId;
    let seq = 2;
    while (proj.prefabs[pid]) {
      pid = `${baseId}_${seq++}`;
    }
    const cleanName = customName?.trim() || `${ent.name} 模板`;
    const res = this.session.dispatch({
      type: 'save_entity_as_prefab',
      entityId: ent.id,
      prefabId: pid,
      name: cleanName,
      linkSourceEntity: true,
    });
    if (res.ok && res.createdPrefabId) {
      this.setSelectedEntityIds([ent.id]);
    }
  }

  private instantiatePrefabOntoViewport(prefabId: string): void {
    const proj = this.session.getProject();
    const pref = proj.prefabs[prefabId];
    if (!pref) return;
    const count = this.session.getPrefabInstanceCount(prefabId);
    const vw = proj.viewport.width;
    const vh = proj.viewport.height;
    const maxY = proj.rhythmTrack?.enabled ? Math.max(96, proj.rhythmTrack.yTop - 56) : Math.max(120, vh - 64);
    const x = Math.round(140 + ((count * 76) % Math.max(120, vw - 240)));
    const y = Math.round(84 + ((count * 34) % Math.max(48, maxY - 84)));
    const res = this.session.dispatch({ type: 'instantiate_prefab', prefabId, x, y });
    if (res.ok && res.createdEntityId) {
      this.setSelectedEntityIds([res.createdEntityId]);
    }
  }

  private renderPrefabInspector(proj: EcsProjectV2, prefab: EcsPrefabDef): void {
    renderPrefabInspectorPanel(this.dom.rightTitleEl, this.dom.rightContentEl, proj, prefab, this.session, {
      componentCatalog: COMPONENT_CATALOG,
      spriteOptions: HD_SPRITE_OPTIONS,
      createSliderRow: createWorkbenchSliderRow,
      onBackToEntity: () => {
        this.selectedPrefabId = null;
        this.renderAllPanels();
      },
      onInstantiatePrefab: (prefabId) => this.instantiatePrefabOntoViewport(prefabId),
      onSelectInstance: (entityId) => this.setSelectedEntityIds([entityId]),
      onMutateLiveMaterial: (prefabId, patch) =>
        this.liveMutator.mutatePrefabMaterial(this.session.getProject(), prefabId, patch),
      onMutateLiveLight: (prefabId, patch) =>
        this.liveMutator.mutatePrefabLight(this.session.getProject(), prefabId, patch),
    });
  }

  private buildSceneSections(proj: EcsProjectV2): HTMLElement[] {
    return buildSceneAndHistorySections(
      proj,
      this.session,
      this.runtime,
      () => {
        this.previewRuntime.markDirty();
        this.previewRuntime.renderPreviewNow();
      },
      {
        onPlayCutscene: (cutsceneId) => this.previewRuntime.playCutscene(cutsceneId),
        onCritiqueCutscene: (cutsceneId) => this.previewRuntime.critiqueCutscene(cutsceneId),
        fovPreviewEnabled: this.mapState.showFovPreview,
        onToggleFovPreview: () => {
          this.mapState.showFovPreview = !this.mapState.showFovPreview;
          this.previewRuntime.markDirty();
          this.mapCanvasCtrl.renderOverlay();
          this.renderRightPanel();
        },
      },
    );
  }

  private renderRightPanel(): void {
    this.dom.rightContentEl.textContent = '';
    const proj = this.session.getProject();

    if (this.lastDiagReport) {
      this.dom.rightContentEl.appendChild(buildDiagReportBox(this.lastDiagReport));
    }

    if (this.selectedPrefabId && proj.prefabs[this.selectedPrefabId]) {
      this.renderPrefabInspector(proj, proj.prefabs[this.selectedPrefabId]);
      return;
    }

    this.dom.rightTitleEl.textContent =
      this.selectedEntityIds.length > 1 ? '多選批次操作與元件檢查器' : 'ECS 元件檢查器與沙盒腳本';
    if (this.selectedEntityIds.length > 1) {
      this.dom.rightContentEl.appendChild(
        buildMultiSelectInspectorSection(proj, this.session, this.selectedEntityIds, (ids) =>
          this.setSelectedEntityIds(ids),
        ),
      );
    }
    const ent = proj.entities.find((e) => e.id === this.selectedEntityId);
    const sceneSections = this.buildSceneSections(proj);
    if (!ent) {
      const empty = document.createElement('p');
      empty.className = 'p7-empty-note';
      empty.textContent = '請從左側階層樹選取任一實體以檢視或編輯其 ECS 元件與 PBR 材質。';
      this.dom.rightContentEl.append(empty, ...sceneSections);
      return;
    }

    const entitySections = buildEntityInspectorSections(proj, ent, this.session, this.atlas, {
      systemCount: this.runtime.world.getSystemPipeline().length,
      liveMutator: this.liveMutator,
      onSaveEntityAsPrefab: (entityId) => this.saveEntityAsPrefabQuick(entityId),
      onEditPrefabTemplate: (prefabId) => {
        this.selectedPrefabId = prefabId;
        this.renderAllPanels();
      },
      onOpenEventGraph: (scriptId) => this.setCenterMode('event_graph', scriptId),
    });
    this.dom.rightContentEl.append(...entitySections, ...sceneSections);
  }

  private mountModalOrDestroy<T extends { element: HTMLElement; destroy(): void }>(modal: T): T | null {
    if (this.destroyed) { modal.destroy(); return null; }
    this.modalPortalEl.appendChild(modal.element);
    return modal;
  }

  public async openExternalImportModal(files?: readonly File[], tab?: 'standard' | 'forge' | 'packs'): Promise<void> {
    if (this.destroyed) return;
    if (!this.externalImportModal) {
      this.externalImportLoadPromise ??= import('./ExternalImportModalView.ts')
        .then(({ ExternalImportModalView }) => {
          const modal = new ExternalImportModalView({
            onCommit: (result, options) => this.handleExternalImportCommit(result, options),
            getProject: () => this.session.getProject(),
            onCommitCommands: (cmds, summary, focusHint) => this.handleAtomicAssetCommands(cmds, summary, focusHint),
          });
          this.externalImportModal = this.mountModalOrDestroy(modal);
          return modal;
        })
        .finally(() => { this.externalImportLoadPromise = null; });
      await this.externalImportLoadPromise;
    }
    if (this.destroyed || !this.externalImportModal) return;
    if (files && files.length > 0) this.externalImportModal.openWithFiles(files, tab ?? 'standard');
    else this.externalImportModal.open();
  }

  public async openAudioBankModal(notice?: string): Promise<void> {
    if (this.destroyed) return;
    if (!this.audioBankPanel) {
      this.audioBankLoadPromise ??= import('./EcsWorkbenchAudioBankPanel.ts').then(({ EcsWorkbenchAudioBankPanel }) =>
        (this.audioBankPanel = this.mountModalOrDestroy(new EcsWorkbenchAudioBankPanel({
          session: this.session, host: this.host,
          onStatusMessage: (msg) => { this.dom.statusLeftEl.textContent = msg; },
        }))),
      ).finally(() => { this.audioBankLoadPromise = null; });
      await this.audioBankLoadPromise;
    }
    if (!this.destroyed) this.audioBankPanel?.open(notice);
  }

  public async openAssetSpecModal(): Promise<void> {
    if (this.destroyed) return;
    if (!this.assetSpecPanel) {
      this.assetSpecLoadPromise ??= import('./EcsWorkbenchAssetSpecPanel.ts').then(({ EcsWorkbenchAssetSpecPanel }) =>
        (this.assetSpecPanel = this.mountModalOrDestroy(new EcsWorkbenchAssetSpecPanel({
          session: this.session, onAtlasMutated: () => this.syncCommittedAtlas(this.session.getProject()),
          onStatusMessage: (msg) => { this.dom.statusLeftEl.textContent = msg; },
        }))),
      ).finally(() => { this.assetSpecLoadPromise = null; });
      await this.assetSpecLoadPromise;
    }
    this.assetSpecPanel?.open();
  }

  public async openCloudPublishModal(): Promise<void> {
    if (this.destroyed) return;
    if (!this.cloudPublishModal) {
      this.cloudPublishLoadPromise ??= import('./CloudPublishModalView.ts')
        .then(({ CloudPublishModalView }) => {
          this.cloudPublishModal = this.mountModalOrDestroy(new CloudPublishModalView());
          return this.cloudPublishModal;
        })
        .finally(() => { this.cloudPublishLoadPromise = null; });
      await this.cloudPublishLoadPromise;
    }
    if (!this.destroyed && this.cloudPublishModal) this.cloudPublishModal.open(this.session.getProject());
  }

  public async openModelAtelierModal(initialModelId?: string): Promise<void> {
    if (this.destroyed) return;
    if (!this.modelAtelierModal) {
      this.modelAtelierLoadPromise ??= import('./ModelAtelierModalView.ts')
        .then(({ ModelAtelierModalView }) => {
          this.modelAtelierModal = this.mountModalOrDestroy(
            new ModelAtelierModalView({
              atlas: this.atlas,
              getProject: () => this.session.getProject(),
              getSpriteOptions: (proj) => collectProjectSpriteOptions(proj),
              onRegisterSprite: (sprite) => {
                if (this.session.dispatch({ type: 'upsert_custom_sprite', sprite }).ok) {
                  this.syncCommittedAtlas(this.session.getProject());
                }
              },
              onSaveModel3D: (model) => {
                const res = this.session.dispatch({ type: 'upsert_model_3d', model });
                if (res.ok) {
                  this.previewRuntime.markDirty();
                  this.previewRuntime.renderPreviewNow();
                  this.dom.statusLeftEl.textContent = `已儲存 3D 模型「${model.name}」（修訂 #${res.revision}）`;
                }
              },
              onDeleteModel3D: (modelId) => { this.session.dispatch({ type: 'remove_model_3d', modelId }); },
              onSpawnModelEntity: (modelId) => {
                const proj = this.session.getProject();
                const modelName = proj.models3d?.[modelId]?.name ?? modelId;
                const spawned = buildSpawnModel3DCommand(proj, this.runtime.getActiveRoomId(), modelId, modelName);
                const res = this.session.dispatch(spawned.command);
                if (res.ok) {
                  this.modelAtelierModal?.close();
                  this.setSelectedEntityIds([res.createdEntityId ?? spawned.entityId]);
                  this.previewRuntime.renderPreviewNow();
                  this.dom.statusLeftEl.textContent = `已於場景生成 3D 模型實體「${modelName}」`;
                }
              },
            }),
          );
          return this.modelAtelierModal;
        })
        .finally(() => { this.modelAtelierLoadPromise = null; });
      await this.modelAtelierLoadPromise;
    }
    if (!this.destroyed && this.modelAtelierModal) this.modelAtelierModal.open(initialModelId);
  }

  private syncCommittedAtlas(updatedProj: EcsProjectV2): void {
    this.syncedCustomSpriteIds = syncProjectCustomSpritesToAtlas(this.atlas, updatedProj, this.syncedCustomSpriteIds);
    if (this.previewGpuInitialized) this.previewGpu.syncAtlasIfDirty();
    this.callbacks.onAtlasMutated();
  }

  private handleAtomicAssetCommands(
    cmds: EcsStudioCommand[],
    summary: string,
    focusHint?: { leftTab?: 'map' | 'prefabs' | 'atlas' },
    selectEntityId?: string,
  ): void {
    if (cmds.length === 0) return;
    const batchRes = this.session.dispatchBatch(cmds, summary);
    if (!batchRes.ok) {
      this.dom.statusLeftEl.textContent = `${summary} 失敗：${batchRes.errors.join('; ') || batchRes.summary}`;
      return;
    }
    this.syncCommittedAtlas(this.session.getProject());
    if (focusHint?.leftTab) this.setLeftTab(focusHint.leftTab);
    if (selectEntityId) this.setSelectedEntityIds([batchRes.createdEntityId ?? selectEntityId]);
    this.previewRuntime.markDirty();
    this.previewRuntime.renderPreviewNow();
    this.renderAllPanels();
    this.dom.statusLeftEl.textContent = `${summary}（修訂 #${batchRes.revision} · 可按復原還原）`;
  }

  private handleExternalImportCommit(result: InteropImportResult, options: InteropCommitOptions): void {
    const cmds = buildInteropStudioCommands(result, this.session.getProject(), options);
    if (cmds.length === 0) return;
    const batchRes = this.session.dispatchBatch(cmds, `外部匯入 ${result.sourceName}`);
    if (!batchRes.ok) {
      this.dom.statusLeftEl.textContent = `外部匯入失敗：${batchRes.errors.join('; ') || batchRes.summary}`;
      return;
    }
    const updatedProj = this.session.getProject();
    this.syncCommittedAtlas(updatedProj);

    if (result.rooms.length > 0) {
      this.setLeftTab('map');
      this.previewRuntime.switchActiveRoom(result.rooms[0].id);
      const reach = analyzeWorldMapReachability(updatedProj);
      this.lastDiagReport = {
        ok: reach.pass,
        headline: `外部匯入完成 · ${result.sourceName} (${reach.softLockRisks.length} 軟鎖)`,
        lines: [
          result.summary,
          `可達房間：${reach.reachableRoomIds.length} / ${updatedProj.worldMap?.rooms.length ?? 0}`,
          ...(reach.softLockRisks.length > 0 ? reach.softLockRisks.slice(0, 3) : ['BFS 連通性與鑰匙依賴驗證全數通過']),
        ],
      };
      this.dom.statusLeftEl.textContent =
        `已匯入 ${result.sourceName}：${result.rooms.length} 房間 · ${result.tileDefs.length} 瓦片 · ` +
        `${reach.softLockRisks.length} 軟鎖（可按復原還原）`;
      this.renderRightPanel();
    } else {
      this.setLeftTab(options.createTileFromSprite ? 'map' : 'atlas');
      this.dom.statusLeftEl.textContent =
        `已匯入 ${result.sourceName}：${result.customSprites.length} 張無損精靈至 MaxRects 圖集池（可按復原還原）`;
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.unsubSession();
    this.ac.abort();
    this.dropRouter.destroy();
    this.viewportHud.destroy();
    this.workbenchOverlays.destroy();
    this.mapCanvasCtrl.destroy();
    this.worldRulesPanel.destroy();
    this.externalImportModal?.destroy(); this.externalImportModal = null;
    this.cloudPublishModal?.destroy(); this.cloudPublishModal = null;
    this.modelAtelierModal?.destroy(); this.modelAtelierModal = null;
    this.audioBankPanel?.destroy(); this.audioBankPanel = null;
    this.assetSpecPanel?.destroy(); this.assetSpecPanel = null;
    this.eventGraphView?.destroy(); this.eventGraphView = null;
    this.previewGpu.dispose();
    this.modalPortalEl.remove();
    this.element.remove();
  }
}
