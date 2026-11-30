import { ECS_ASSET_ORIGINS, ECS_ASSET_ROLES, type AssetOrigin, type AssetSlotRole, type EcsAssetSlotDef, type EcsAssetSpecDef } from '../core/ecs/EcsAssetSpec.ts';
import type { EcsCommandResult, EcsStudioCommand, EcsStudioSession } from '../core/ecs/EcsStudioSession.ts';
import { sliceHumanSpritesheet, type HumanAssetOrigin, type HumanSheetSliceResult } from '../core/interop/HumanPackImporter.ts';
import type { DecodedPngImage } from '../core/interop/InteropTypes.ts';
import { PIXEL_FORGE_PALETTES } from '../core/interop/PixelForgeQuantizer.ts';
import { decodePngRgba } from '../core/interop/PngDecoder.ts';

export interface AssetSpecPanelCallbacks {
  session: EcsStudioSession;
  onAtlasMutated: () => void;
  onStatusMessage?: (msg: string) => void;
}
type AssetSpecTab = 'spec' | 'human_sheet';
type InputSpec = { type: string; placeholder?: string; min?: string; max?: string; step?: string; value?: string; accept?: string };

const DEMO_SHEET_URL = './assets/engine4/hero_32x32_sheet.png';
const HUMAN_ORIGINS: readonly [HumanAssetOrigin, string][] = [
  ['human_cc0', 'human_cc0（CC0 人類像素）'],
  ['human_custom', 'human_custom（自製手繪像素）'],
];
const ORIGIN_LABELS: Readonly<Record<AssetOrigin, string>> = {
  human_cc0: 'CC0 人類', human_custom: '自製人類', procedural: '程序化', ai_static: 'AI 靜態',
};
const STATUS_LABELS: Readonly<Record<EcsAssetSlotDef['status'], string>> = {
  placeholder: '佔位', generated: '已生成', verified: '已驗證',
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, testId?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  if (testId) n.dataset.testid = testId;
  return n;
}
function mkBtn(cls: string, text: string, testId: string, onClick: () => void, signal?: AbortSignal): HTMLButtonElement {
  const b = el('button', cls, text, testId);
  b.type = 'button';
  b.addEventListener('click', onClick, signal ? { signal } : undefined);
  return b;
}
function mkInput(cls: string, s: InputSpec, testId: string): HTMLInputElement {
  const i = el('input', cls, undefined, testId);
  i.type = s.type;
  if (s.placeholder !== undefined) i.placeholder = s.placeholder;
  if (s.min !== undefined) i.min = s.min;
  if (s.max !== undefined) i.max = s.max;
  if (s.step !== undefined) i.step = s.step;
  if (s.value !== undefined) i.value = s.value;
  if (s.accept !== undefined) i.accept = s.accept;
  return i;
}
function mkSelect(testId: string, opts: readonly [string, string][], onChange?: () => void, signal?: AbortSignal): HTMLSelectElement {
  const sel = el('select', 'p7-select p7-mono', undefined, testId);
  for (const [val, label] of opts) { const o = el('option', undefined, label); o.value = val; sel.appendChild(o); }
  if (onChange) sel.addEventListener('change', onChange, signal ? { signal } : undefined);
  return sel;
}
function mkField(label: string, ctrl: HTMLElement): HTMLLabelElement {
  const w = el('label', 'p7-rule-field');
  w.append(el('span', undefined, label), ctrl);
  return w;
}
function wrap(cls: string, ...children: Node[]): HTMLDivElement {
  const d = el('div', cls);
  d.append(...children);
  return d;
}
function buildSlotPrompt(spec: EcsAssetSpecDef, slot: EcsAssetSlotDef): string {
  const pal = PIXEL_FORGE_PALETTES.find((p) => p.id === spec.paletteId);
  return [
    `[Pixer Asset Spec] id=${slot.id}, role=${slot.role}, size=${slot.targetWidth ?? spec.tileSize}x${slot.targetHeight ?? spec.tileSize}px`,
    `theme="${spec.theme}"`, pal ? `palette=${pal.id} (${pal.colors.slice(0, 6).join(', ')})` : undefined,
    spec.perspectiveHint ? `perspective=${spec.perspectiveHint}` : undefined, spec.lightDirection ? `light=${spec.lightDirection}` : undefined,
    slot.expectedOrigin ? `origin=${slot.expectedOrigin}` : undefined, slot.promptHint ? `hint="${slot.promptHint}"` : undefined,
    slot.notes ? `notes="${slot.notes}"` : undefined,
  ].filter(Boolean).join(' | ');
}

/**
 * Workstation 2.0 Asset Bible & 1:1 Lossless Human Spritesheet Slicer Modal:
 * manages `project.assetSpec` via transactional `EcsStudioSession` commands and slices
 * human pixel sheets 1:1 without resizing or dithering.
 */
export class EcsWorkbenchAssetSpecPanel {
  public readonly element: HTMLDivElement;
  private readonly ac = new AbortController();
  private readonly session: EcsStudioSession;
  private readonly onAtlasMutated: () => void;
  private readonly onStatusMessage?: (msg: string) => void;
  private readonly noticeEl: HTMLDivElement;
  private readonly errorEl: HTMLDivElement;
  private readonly tabSpecBtn: HTMLButtonElement;
  private readonly tabSheetBtn: HTMLButtonElement;
  private readonly specPaneEl: HTMLDivElement;
  private readonly sheetPaneEl: HTMLDivElement;
  private readonly themeInput: HTMLInputElement;
  private readonly paletteSelect: HTMLSelectElement;
  private readonly tileSizeInput: HTMLInputElement;
  private readonly progressEl: HTMLDivElement;
  private readonly slotIdInput: HTMLInputElement;
  private readonly slotRoleSelect: HTMLSelectElement;
  private readonly slotOriginSelect: HTMLSelectElement;
  private readonly slotListEl: HTMLDivElement;
  private readonly fileInput: HTMLInputElement;
  private readonly tileWInput: HTMLInputElement;
  private readonly tileHInput: HTMLInputElement;
  private readonly sheetOriginSelect: HTMLSelectElement;
  private readonly sheetPaletteSelect: HTMLSelectElement;
  private readonly gradeSlider: HTMLInputElement;
  private readonly sheetMetaEl: HTMLDivElement;
  private readonly contactImgEl: HTMLImageElement;
  private readonly contactEmptyEl: HTMLDivElement;
  private readonly importSliceBtn: HTMLButtonElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private decodedSheet: { packId: string; image: DecodedPngImage } | null = null;
  private lastSliceResult: HumanSheetSliceResult | null = null;
  private contactSheetUrl: string | null = null;
  private destroyed = false;

  constructor(cb: AssetSpecPanelCallbacks) {
    this.session = cb.session;
    this.onAtlasMutated = cb.onAtlasMutated;
    this.onStatusMessage = cb.onStatusMessage;
    const { signal } = this.ac;

    this.element = el('div', 'p7-interop-backdrop', undefined, 'asset-spec-modal');
    this.element.hidden = true;
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-modal', 'true');
    this.element.setAttribute('aria-label', '資產規格與人類圖集切片 (Asset Bible)');

    const header = wrap('p7-interop-header', wrap('p7-interop-title-wrap', el('h2', 'p7-interop-title', '風格聖經與人類圖集切片 · Asset Bible & Sheet Slicer'), el('div', 'p7-interop-subtitle', '管理風格聖經、缺口追蹤與 Anti-Slop 血統，並 1:1 無損切片人類像素格表（支援單步復原）。')), mkBtn('p7-btn p7-btn-xs', '關閉 (Esc)', 'asset-spec-close', () => this.close(), signal));
    this.noticeEl = el('div', 'p7-interop-status is-ok', undefined, 'asset-spec-notice');
    this.errorEl = el('div', 'p7-interop-status is-error', undefined, 'asset-spec-error');
    this.noticeEl.hidden = true;
    this.errorEl.hidden = true;
    this.tabSpecBtn = mkBtn('p7-seg-btn is-active', '風格聖經與缺口追蹤', 'asset-spec-tab-spec', () => this.setTab('spec'), signal);
    this.tabSheetBtn = mkBtn('p7-seg-btn', '人類圖集 1:1 無損切片', 'asset-spec-tab-human-sheet', () => this.setTab('human_sheet'), signal);
    const palOpts: [string, string][] = PIXEL_FORGE_PALETTES.map((p) => [p.id, p.label]);

    // Tab 1: Style Bible & Gap Tracker
    this.themeInput = mkInput('p7-input', { type: 'text', placeholder: '例：暗黑黑曜石地城 HD-2D' }, 'asset-spec-theme');
    this.paletteSelect = mkSelect('asset-spec-palette', [['', '（未指定）'], ...palOpts]);
    this.tileSizeInput = mkInput('p7-input p7-mono', { type: 'number', min: '8', max: '128', step: '8' }, 'asset-spec-tilesize');
    this.progressEl = el('div', 'p7-rule-card p7-aspec-progress', undefined, 'asset-spec-progress');
    this.slotIdInput = mkInput('p7-input p7-mono', { type: 'text', placeholder: '槽位 ID（例：hero_idle）' }, 'asset-spec-slot-id');
    this.slotRoleSelect = mkSelect('asset-spec-slot-role', ECS_ASSET_ROLES.map((r) => [r, r]));
    this.slotOriginSelect = mkSelect('asset-spec-slot-origin', ECS_ASSET_ORIGINS.map((o) => [o, `${o} (${ORIGIN_LABELS[o]})`]));
    this.slotListEl = el('div', 'p7-aspec-slot-list', undefined, 'asset-spec-slot-list');
    this.specPaneEl = wrap(
      'p7-aspec-pane',
      wrap('p7-rule-card', wrap('p7-aspec-grid', mkField('主題 Theme', this.themeInput), mkField('調色盤 Palette', this.paletteSelect), mkField('瓦片尺寸 (px)', this.tileSizeInput)), wrap('p7-aspec-bar', mkBtn('p7-btn p7-btn-xs p7-btn-accent', '儲存風格聖經', 'asset-spec-save', () => this.handleSaveSpec(), signal), mkBtn('p7-btn p7-btn-xs', '一鍵生成灰盒佔位', 'asset-spec-gen-greybox', () => this.handleGenerateGreybox(), signal))),
      this.progressEl,
      wrap('p7-rule-card', wrap('p7-aspec-add-row', this.slotIdInput, this.slotRoleSelect, this.slotOriginSelect, mkBtn('p7-btn p7-btn-xs p7-btn-accent', '+ 新增槽位', 'asset-spec-slot-add', () => this.handleAddSlot(), signal))),
      this.slotListEl,
    );

    // Tab 2: Human Sheet 1:1 Lossless Slicer
    this.fileInput = mkInput('p7-input', { type: 'file', accept: '.png,image/png' }, 'human-sheet-file');
    this.fileInput.addEventListener('change', () => { void this.handleFilePicked(); }, { signal });
    const mkDim = (tid: string) => { const inp = mkInput('p7-input p7-mono', { type: 'number', min: '8', max: '256', step: '8', value: '32' }, tid); inp.addEventListener('change', () => this.recomputeSlice(), { signal }); return inp; };
    this.tileWInput = mkDim('human-sheet-tw');
    this.tileHInput = mkDim('human-sheet-th');
    this.sheetOriginSelect = mkSelect('human-sheet-origin', HUMAN_ORIGINS, () => this.recomputeSlice(), signal);
    this.sheetPaletteSelect = mkSelect('human-sheet-palette', palOpts, () => this.recomputeSlice(), signal);
    const gradeValEl = el('span', 'p7-mono', '0.00');
    this.gradeSlider = mkInput('p7-slider', { type: 'range', min: '0', max: '0.55', step: '0.01', value: '0' }, 'human-sheet-grade');
    this.gradeSlider.addEventListener('input', () => { gradeValEl.textContent = Number(this.gradeSlider.value).toFixed(2); this.recomputeSlice(); }, { signal });
    this.sheetMetaEl = el('div', 'p7-aspec-meta p7-mono', '請選擇 .png 人類像素格表，或點擊「載入內建示範格表」。');
    this.contactEmptyEl = el('div', 'p7-interop-empty', '尚未載入格表 PNG（將顯示帶黃色編號徽章的 2× 聯絡表預覽）');
    this.contactImgEl = el('img', 'p7-aspec-contact-img', undefined, 'human-sheet-contact-img');
    this.contactImgEl.alt = '人類圖集編號聯絡表預覽';
    this.contactImgEl.hidden = true;
    this.sheetPaneEl = wrap(
      'p7-aspec-pane',
      wrap(
        'p7-rule-card',
        wrap('p7-aspec-bar', this.fileInput, mkBtn('p7-btn p7-btn-xs p7-btn-accent', '載入內建示範格表', 'human-sheet-demo', () => { void this.handleLoadDemoSheet(); }, signal)),
        wrap('p7-aspec-sheet-grid', mkField('單格寬度 tileWidth', this.tileWInput), mkField('單格高度 tileHeight', this.tileHInput), mkField('人類資產血統 origin', this.sheetOriginSelect), mkField('色域微調目標盤', this.sheetPaletteSelect)),
        wrap('p7-aspec-grade-row', wrap('p7-aspec-bar', el('span', 'p7-aspec-grade-label', '柔和 Oklab 色域微調強度（1:1 無損保留原筆觸，不縮放不抖動）'), gradeValEl), this.gradeSlider),
      ),
      wrap('p7-interop-preview', this.sheetMetaEl, this.contactEmptyEl, this.contactImgEl),
    );
    this.sheetPaneEl.hidden = true;

    this.undoBtn = mkBtn('p7-btn p7-btn-xs', '復原', 'asset-spec-undo', () => this.handleHistory('undo'), signal);
    this.redoBtn = mkBtn('p7-btn p7-btn-xs', '重做', 'asset-spec-redo', () => this.handleHistory('redo'), signal);
    this.importSliceBtn = mkBtn('p7-primary-cta', '批次匯入切片至圖集', 'human-sheet-import', () => this.handleImportSlices(), signal);
    this.importSliceBtn.disabled = true;
    this.importSliceBtn.hidden = true;
    const body = wrap('p7-interop-body', this.noticeEl, this.errorEl, wrap('p7-segmented', this.tabSpecBtn, this.tabSheetBtn), this.specPaneEl, this.sheetPaneEl);
    const footer = wrap('p7-interop-footer', wrap('p7-toolbar-group', this.undoBtn, this.redoBtn), wrap('p7-interop-footer-actions', this.importSliceBtn));
    this.element.appendChild(wrap('p7-interop-dialog p7-aspec-dialog', header, body, footer));

    this.element.addEventListener('click', (e) => { if (e.target === this.element) this.close(); }, { signal });
    window.addEventListener('keydown', (e) => { if (!this.element.hidden && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); } }, { signal });
  }

  public isOpen(): boolean { return !this.destroyed && !this.element.hidden; }
  public close(): void { this.element.hidden = true; }
  public open(initialTab?: AssetSpecTab): void {
    if (this.destroyed) return;
    this.element.hidden = false;
    this.setError('');
    this.setNotice('');
    if (initialTab) this.setTab(initialTab);
    this.syncFromSession();
  }
  private setTab(tab: AssetSpecTab): void {
    this.tabSpecBtn.classList.toggle('is-active', tab === 'spec');
    this.tabSheetBtn.classList.toggle('is-active', tab === 'human_sheet');
    this.specPaneEl.hidden = tab !== 'spec';
    this.sheetPaneEl.hidden = tab !== 'human_sheet';
    this.importSliceBtn.hidden = tab !== 'human_sheet';
    this.setError('');
  }
  public syncFromSession(): void {
    if (this.destroyed) return;
    const proj = this.session.getProject();
    const spec = proj.assetSpec;
    this.themeInput.value = spec?.theme ?? proj.meta.title ?? '';
    this.paletteSelect.value = spec?.paletteId ?? '';
    this.tileSizeInput.value = String(spec?.tileSize ?? proj.worldMap?.tileSize ?? 32);
    this.undoBtn.disabled = !this.session.canUndo();
    this.redoBtn.disabled = !this.session.canRedo();
    this.renderProgressAndSlots(spec);
  }
  private renderProgressAndSlots(spec: EcsAssetSpecDef | undefined): void {
    const slots = spec ? Object.values(spec.slots) : [];
    const total = slots.length;
    const verified = slots.filter((s) => s.status === 'verified').length;
    const pct = total > 0 ? Math.round((verified / total) * 100) : 0;
    const counts: Record<AssetOrigin, number> = { human_cc0: 0, human_custom: 0, procedural: 0, ai_static: 0 };
    for (const s of slots) { const o = s.actualOrigin ?? s.expectedOrigin; if (o) counts[o]++; }
    const fill = el('div', 'p7-aspec-bar-fill');
    fill.style.width = `${pct}%`;
    this.progressEl.textContent = '';
    this.progressEl.append(
      wrap('p7-aspec-bar', el('span', 'p7-aspec-prog-title', `缺口覆蓋進度：已驗證 ${verified} / 總槽位 ${total}`), el('span', 'p7-mono p7-aspec-prog-pct', `${pct}%`)),
      wrap('p7-aspec-bar-track', fill),
      wrap('p7-interop-tags', ...ECS_ASSET_ORIGINS.map((o) => el('span', 'p7-interop-tag p7-mono', `${o}: ${counts[o]}`))),
    );
    this.slotListEl.textContent = '';
    if (total === 0) { this.slotListEl.appendChild(el('div', 'p7-interop-empty', '尚未建立資產槽位，請於上方儲存風格聖經並新增槽位。')); return; }
    for (const slot of slots) {
      this.slotListEl.appendChild(wrap(
        'p7-aspec-slot-row',
        el('span', 'p7-aspec-slot-id p7-mono', slot.id), el('span', 'p7-aspec-role p7-mono', slot.role),
        el('span', `p7-aspec-pill is-${slot.status}`, STATUS_LABELS[slot.status]),
        el('span', 'p7-aspec-origin p7-mono', slot.actualOrigin ?? slot.expectedOrigin ?? '未指定'),
        mkBtn('p7-btn p7-btn-xs', '複製 Prompt', `asset-slot-copy-${slot.id}`, () => { if (spec) void this.handleCopyPrompt(spec, slot); }),
      ));
    }
  }
  private applyResult(res: EcsCommandResult, successMsg: string, mutatedAtlas = false): boolean {
    if (!res.ok) { this.setError(res.errors.length > 0 ? res.errors.join('；') : res.summary); return false; }
    this.setError('');
    const note = `${successMsg}（修訂 #${res.revision}）`;
    this.setNotice(note);
    this.onStatusMessage?.(note);
    if (mutatedAtlas) this.onAtlasMutated();
    this.syncFromSession();
    return true;
  }
  private handleSaveSpec(): void {
    const cur = this.session.getAssetSpec();
    const theme = this.themeInput.value.trim();
    const tileSize = Math.round(Number(this.tileSizeInput.value) || 32);
    const paletteId = this.paletteSelect.value.trim();
    const nextSpec: EcsAssetSpecDef = { ...(cur ?? { theme, tileSize, slots: {} }), theme, tileSize, slots: cur?.slots ?? {} };
    if (paletteId) nextSpec.paletteId = paletteId; else delete nextSpec.paletteId;
    this.applyResult(this.session.dispatch({ type: 'set_asset_spec', spec: nextSpec, merge: false }), `已儲存風格聖經「${theme}」`);
  }
  private handleGenerateGreybox(): void {
    const res = this.session.dispatch({ type: 'generate_greybox_placeholders' });
    this.applyResult(res, res.summary || '已生成灰盒佔位精靈', true);
  }
  private handleAddSlot(): void {
    const id = this.slotIdInput.value.trim();
    const res = this.session.dispatch({ type: 'upsert_asset_slot', slot: { id, role: this.slotRoleSelect.value as AssetSlotRole, expectedOrigin: this.slotOriginSelect.value as AssetOrigin, status: 'placeholder' } });
    if (this.applyResult(res, `已新增資產槽位「${id}」`)) this.slotIdInput.value = '';
  }
  private async handleCopyPrompt(spec: EcsAssetSpecDef, slot: EcsAssetSlotDef): Promise<void> {
    const prompt = buildSlotPrompt(spec, slot);
    try { if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) { await navigator.clipboard.writeText(prompt); this.setNotice(`已複製槽位「${slot.id}」提示詞至剪貼簿。`); return; } } catch { /* fallback */ }
    this.setNotice(`槽位提示詞：${prompt}`);
  }
  private async handleFilePicked(): Promise<void> {
    const file = this.fileInput.files?.[0];
    if (!file) return;
    try {
      this.decodedSheet = { packId: file.name.replace(/\.png$/i, '') || 'human_sheet', image: decodePngRgba(new Uint8Array(await file.arrayBuffer())) };
      this.recomputeSlice();
    } catch (err) { this.setError(`PNG 解碼失敗：${err instanceof Error ? err.message : String(err)}`); }
  }
  private async handleLoadDemoSheet(): Promise<void> {
    this.setError('');
    try {
      const resp = await fetch(DEMO_SHEET_URL);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const decoded = decodePngRgba(new Uint8Array(await resp.arrayBuffer()));
      this.tileWInput.value = '32';
      this.tileHInput.value = '32';
      this.decodedSheet = { packId: 'hero_32x32_demo', image: decoded };
      this.recomputeSlice();
      this.setNotice(`已載入內建示範格表 (${decoded.width}×${decoded.height}px · 1:1 無損切片就緒)。`);
    } catch (err) { this.setError(`載入內建示範格表失敗：${err instanceof Error ? err.message : String(err)}`); }
  }
  private recomputeSlice(): void {
    if (!this.decodedSheet) return;
    const tileWidth = Math.round(Number(this.tileWInput.value) || 32);
    const tileHeight = Math.round(Number(this.tileHInput.value) || 32);
    const origin = (this.sheetOriginSelect.value as HumanAssetOrigin) || 'human_cc0';
    const strength = Math.max(0, Math.min(0.55, Number(this.gradeSlider.value) || 0));
    const palette = PIXEL_FORGE_PALETTES.find((p) => p.id === this.sheetPaletteSelect.value);
    try {
      const res = sliceHumanSpritesheet(this.decodedSheet.image, {
        packId: this.decodedSheet.packId, tileWidth, tileHeight, origin,
        ...(strength > 0 && palette ? { softGrade: { paletteHex: palette.colors, strength } } : {}),
      });
      this.lastSliceResult = res;
      this.setError('');
      this.revokeContactSheetUrl();
      this.contactSheetUrl = URL.createObjectURL(new Blob([new Uint8Array(res.contactSheetPng)], { type: 'image/png' }));
      this.contactImgEl.src = this.contactSheetUrl;
      this.contactImgEl.hidden = false;
      this.contactEmptyEl.hidden = true;
      this.importSliceBtn.disabled = res.customSprites.length === 0;
      const warn = res.warnings.length > 0 ? ` · ⚠ ${res.warnings[0]}` : '';
      this.sheetMetaEl.textContent = `${res.packId} | 網格 ${res.gridCols}×${res.gridRows} (${res.tileWidth}×${res.tileHeight}px) | 有效切片 ${res.customSprites.length} 格 | 血統 ${res.origin}${warn}`;
    } catch (err) {
      this.lastSliceResult = null;
      this.importSliceBtn.disabled = true;
      this.setError(`切片失敗：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  private handleImportSlices(): void {
    const res = this.lastSliceResult;
    if (!res || res.customSprites.length === 0) return;
    const cmds: EcsStudioCommand[] = res.customSprites.map((sp) => ({ type: 'upsert_custom_sprite', sprite: { ...sp, origin: res.origin } }));
    this.applyResult(this.session.dispatchBatch(cmds, `無損匯入人類格表「${res.packId}」(${cmds.length} 格)`), `已批次匯入 ${cmds.length} 個 1:1 無損精靈切片至圖集`, true);
  }
  private handleHistory(dir: 'undo' | 'redo'): void {
    const res = dir === 'undo' ? this.session.undo() : this.session.redo();
    if (res.ok) { this.setError(''); this.setNotice(`已${dir === 'undo' ? '復原' : '重做'}變更（修訂 #${res.revision}）`); this.onAtlasMutated(); this.syncFromSession(); }
  }
  private revokeContactSheetUrl(): void {
    if (this.contactSheetUrl) { URL.revokeObjectURL(this.contactSheetUrl); this.contactSheetUrl = null; }
  }
  private setNotice(msg: string): void { this.noticeEl.textContent = msg; this.noticeEl.hidden = !msg; }
  private setError(msg: string): void { this.errorEl.textContent = msg; this.errorEl.hidden = !msg; }
  public destroy(): void {
    this.destroyed = true;
    this.revokeContactSheetUrl();
    this.ac.abort();
    this.element.remove();
  }
}
