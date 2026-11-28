import {
  ECS_AUDIO_BGM_KEYS,
  ECS_AUDIO_SFX_KEYS,
  ECS_AUDIO_TACTILE_KEYS,
  type EcsAudioChannel,
  type EcsAudioManifestDef,
} from '../core/ecs/EcsAudioSchema.ts';
import type { EcsCommandResult, EcsStudioSession } from '../core/ecs/EcsStudioSession.ts';
import type { EngineHost } from '../core/runtime/EngineHost.ts';

export interface AudioBankPanelCallbacks {
  session: EcsStudioSession;
  host: EngineHost;
  onStatusMessage?: (msg: string) => void;
}

const CHANNEL_META: readonly { id: EcsAudioChannel; label: string; keys: readonly string[] }[] = [
  { id: 'sfx', label: 'SFX 音效', keys: ECS_AUDIO_SFX_KEYS },
  { id: 'bgm', label: 'BGM 配樂', keys: ECS_AUDIO_BGM_KEYS },
  { id: 'tactile', label: 'Tactile 觸覺', keys: ECS_AUDIO_TACTILE_KEYS },
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function mkBtn(
  cls: string,
  text: string,
  testId: string,
  onClick: () => void,
  signal?: AbortSignal,
): HTMLButtonElement {
  const b = el('button', cls, text);
  b.type = 'button';
  b.dataset.testid = testId;
  b.addEventListener('click', onClick, signal ? { signal } : undefined);
  return b;
}

/**
 * Workstation 2.0 External Audio Bank Modal:
 * edits `project.audioManifest` (`baseUrl` + `sfx`/`bgm`/`tactile` cues) via Undo-able
 * `EcsStudioSession` commands and previews audio strictly through `EngineHost`.
 */
export class EcsWorkbenchAudioBankPanel {
  public readonly element: HTMLDivElement;
  private readonly ac = new AbortController();
  private readonly session: EcsStudioSession;
  private readonly host: EngineHost;
  private readonly onStatusMessage?: (msg: string) => void;

  private readonly noticeEl: HTMLDivElement;
  private readonly errorEl: HTMLDivElement;
  private readonly baseUrlInput: HTMLInputElement;
  private readonly tabBtns = new Map<EcsAudioChannel, HTMLButtonElement>();
  private readonly cueListEl: HTMLDivElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly cueInputs = new Map<string, HTMLInputElement>();

  private activeChannel: EcsAudioChannel = 'sfx';
  private destroyed = false;

  constructor(callbacks: AudioBankPanelCallbacks) {
    this.session = callbacks.session;
    this.host = callbacks.host;
    this.onStatusMessage = callbacks.onStatusMessage;
    const { signal } = this.ac;

    this.element = el('div', 'p7-interop-backdrop');
    this.element.dataset.testid = 'audio-bank-modal';
    this.element.hidden = true;
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-modal', 'true');
    this.element.setAttribute('aria-label', '外部音訊素材庫 (Audio Bank)');

    const dialog = el('div', 'p7-interop-dialog p7-audio-dialog');

    // Header
    const header = el('div', 'p7-interop-header');
    const titleWrap = el('div', 'p7-interop-title-wrap');
    titleWrap.append(
      el('h2', 'p7-interop-title', '外部音訊素材庫 · External Audio Bank'),
      el(
        'div',
        'p7-interop-subtitle',
        '僅透過 https://、Cloudflare R2 或相對路徑載入真實 .opus/.mp3 音檔（零程序化合成器 · 變更支援單步復原）。',
      ),
    );
    const closeBtn = mkBtn('p7-btn p7-btn-xs', '關閉 (Esc)', 'audio-bank-close', () => this.close(), signal);
    header.append(titleWrap, closeBtn);

    // Body
    const body = el('div', 'p7-interop-body');

    this.noticeEl = el('div', 'p7-interop-status is-ok');
    this.noticeEl.dataset.testid = 'audio-bank-notice';
    this.noticeEl.hidden = true;

    this.errorEl = el('div', 'p7-interop-status is-error');
    this.errorEl.dataset.testid = 'audio-bank-error';
    this.errorEl.hidden = true;

    // Base URL bar
    const baseCard = el('div', 'p7-rule-card');
    const baseRow = el('div', 'p7-audio-base-row');
    this.baseUrlInput = el('input', 'p7-input p7-mono');
    this.baseUrlInput.type = 'text';
    this.baseUrlInput.dataset.testid = 'audio-bank-base-url';
    this.baseUrlInput.placeholder = 'https://cdn.example.com/audio（可留空並於各鍵填入完整 URL）';
    this.baseUrlInput.addEventListener(
      'keydown',
      (e) => { if (e.key === 'Enter') { e.preventDefault(); this.handleSaveBaseUrl(); } },
      { signal },
    );
    const saveBaseBtn = mkBtn(
      'p7-btn p7-btn-xs p7-btn-accent',
      '套用 Base URL',
      'audio-bank-save-base-url',
      () => this.handleSaveBaseUrl(),
      signal,
    );
    baseRow.append(el('span', 'p7-audio-key p7-mono', 'baseUrl'), this.baseUrlInput, saveBaseBtn);
    baseCard.appendChild(baseRow);

    // Channel segmented tabs
    const tabBar = el('div', 'p7-audio-bar');
    const seg = el('div', 'p7-segmented');
    for (const meta of CHANNEL_META) {
      const btn = mkBtn(
        meta.id === this.activeChannel ? 'p7-seg-btn is-active' : 'p7-seg-btn',
        meta.label,
        `audio-bank-tab-${meta.id}`,
        () => this.setChannel(meta.id),
        signal,
      );
      this.tabBtns.set(meta.id, btn);
      seg.appendChild(btn);
    }
    const stopBgmBtn = mkBtn(
      'p7-btn p7-btn-xs',
      '■ 停止 BGM',
      'audio-bank-stop-bgm',
      () => { this.host.previewAudioBgm(null); this.setNotice('已停止背景音樂試聽。'); },
      signal,
    );
    tabBar.append(seg, stopBgmBtn);

    this.cueListEl = el('div', 'p7-audio-list');
    this.cueListEl.dataset.testid = 'audio-bank-list';
    body.append(this.noticeEl, this.errorEl, baseCard, tabBar, this.cueListEl);

    // Footer
    const footer = el('div', 'p7-interop-footer');
    const leftActs = el('div', 'p7-toolbar-group');
    this.undoBtn = mkBtn('p7-btn p7-btn-xs', '復原', 'audio-bank-undo', () => this.handleUndo(), signal);
    this.redoBtn = mkBtn('p7-btn p7-btn-xs', '重做', 'audio-bank-redo', () => this.handleRedo(), signal);
    leftActs.append(this.undoBtn, this.redoBtn);

    const rightActs = el('div', 'p7-interop-footer-actions');
    const saveAllBtn = mkBtn(
      'p7-primary-cta',
      '套用全部通道變更',
      'audio-bank-save-all',
      () => this.handleSaveActiveChannelBatch(),
      signal,
    );
    rightActs.appendChild(saveAllBtn);

    footer.append(leftActs, rightActs);
    dialog.append(header, body, footer);
    this.element.appendChild(dialog);

    this.element.addEventListener('click', (e) => { if (e.target === this.element) this.close(); }, { signal });
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.element.hidden && e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.close();
        }
      },
      { signal },
    );
  }

  public isOpen(): boolean { return !this.destroyed && !this.element.hidden; }

  public open(notice?: string): void {
    if (this.destroyed) return;
    this.element.hidden = false;
    this.clearError();
    if (notice) this.setNotice(notice);
    else this.noticeEl.hidden = true;
    this.syncFromSession();
  }

  public close(): void { this.element.hidden = true; }

  public syncFromSession(): void {
    if (this.destroyed) return;
    const manifest = this.session.getAudioManifest();
    this.baseUrlInput.value = manifest?.baseUrl ?? '';
    this.undoBtn.disabled = !this.session.canUndo();
    this.redoBtn.disabled = !this.session.canRedo();
    this.updateTabLabels(manifest);
    this.renderCueList(manifest);
  }

  private setChannel(channel: EcsAudioChannel): void {
    this.activeChannel = channel;
    for (const [id, btn] of this.tabBtns) btn.classList.toggle('is-active', id === channel);
    this.clearError();
    this.renderCueList(this.session.getAudioManifest());
  }

  private updateTabLabels(manifest: EcsAudioManifestDef | undefined): void {
    for (const meta of CHANNEL_META) {
      const btn = this.tabBtns.get(meta.id);
      if (!btn) continue;
      const map = manifest?.[meta.id] as Record<string, string> | undefined;
      btn.textContent = `${meta.label} (${map ? Object.keys(map).length : 0}/${meta.keys.length})`;
      btn.classList.toggle('is-active', meta.id === this.activeChannel);
    }
  }

  private renderCueList(manifest: EcsAudioManifestDef | undefined): void {
    this.cueListEl.textContent = '';
    this.cueInputs.clear();
    const meta = CHANNEL_META.find((c) => c.id === this.activeChannel) ?? CHANNEL_META[0];
    const channelMap = (manifest?.[meta.id] as Record<string, string> | undefined) ?? {};

    for (const key of meta.keys) {
      const currentVal = channelMap[key] ?? '';
      const row = el('div', 'p7-audio-row');

      const input = el('input', 'p7-input p7-mono');
      input.type = 'text';
      input.value = currentVal;
      input.placeholder = `https://cdn.example.com/${meta.id}/${key}.opus`;
      input.dataset.testid = `audio-cue-input-${meta.id}-${key}`;
      input.setAttribute('aria-label', `${meta.id}.${key} 音訊 URL`);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); this.handleSaveCue(meta.id, key, input.value); }
      });
      this.cueInputs.set(key, input);

      const saveBtn = mkBtn('p7-btn p7-btn-xs p7-btn-accent', '儲存', `audio-cue-save-${meta.id}-${key}`, () =>
        this.handleSaveCue(meta.id, key, input.value),
      );
      const clearBtn = mkBtn('p7-btn p7-btn-xs p7-btn-danger', '清除', `audio-cue-clear-${meta.id}-${key}`, () =>
        this.handleRemoveCue(meta.id, key),
      );
      clearBtn.disabled = currentVal.length === 0;
      const previewBtn = mkBtn('p7-btn p7-btn-xs', '▶', `audio-cue-preview-${meta.id}-${key}`, () =>
        this.handlePreviewCue(meta.id, key),
      );
      previewBtn.title = `試聽 ${meta.id}.${key}`;

      row.append(el('span', 'p7-audio-key p7-mono', key), input, saveBtn, clearBtn, previewBtn);
      this.cueListEl.appendChild(row);
    }
  }

  private applyResult(res: EcsCommandResult, successMsg: string): boolean {
    if (!res.ok) {
      this.setError(res.errors.length > 0 ? res.errors.join('；') : res.summary);
      return false;
    }
    this.clearError();
    const note = `${successMsg}（修訂 #${res.revision}）`;
    this.setNotice(note);
    this.onStatusMessage?.(note);
    this.syncFromSession();
    return true;
  }

  private buildManifestWithBaseUrl(): EcsAudioManifestDef {
    const cur = this.session.getAudioManifest() ?? {};
    const nextBase = this.baseUrlInput.value.trim();
    return {
      ...(nextBase ? { baseUrl: nextBase } : {}),
      ...(cur.bgm ? { bgm: { ...cur.bgm } } : {}),
      ...(cur.sfx ? { sfx: { ...cur.sfx } } : {}),
      ...(cur.tactile ? { tactile: { ...cur.tactile } } : {}),
    };
  }

  private handleSaveBaseUrl(): void {
    const manifest = this.buildManifestWithBaseUrl();
    const res = this.session.dispatch({ type: 'set_audio_manifest', manifest, merge: false });
    this.applyResult(res, manifest.baseUrl ? `已更新 Base URL：${manifest.baseUrl}` : '已清除 Base URL');
  }

  private handleSaveCue(channel: EcsAudioChannel, key: string, rawUrl: string): void {
    const url = rawUrl.trim();
    if (!url) {
      const curMap = this.session.getAudioManifest()?.[channel] as Record<string, string> | undefined;
      if (curMap && curMap[key] !== undefined) this.handleRemoveCue(channel, key);
      else this.setError(`請為 ${channel}.${key} 輸入有效的 https://、http:// 或相對路徑音訊 URL。`);
      return;
    }
    const res = this.session.dispatch({ type: 'upsert_audio_cue', channel, key, url });
    this.applyResult(res, `已儲存音訊 ${channel}.${key}`);
  }

  private handleRemoveCue(channel: EcsAudioChannel, key: string): void {
    const res = this.session.dispatch({ type: 'remove_audio_cue', channel, key });
    this.applyResult(res, `已移除音訊 ${channel}.${key}`);
  }

  private handleSaveActiveChannelBatch(): void {
    const manifest = this.buildManifestWithBaseUrl();
    const nextChannelMap: Record<string, string> = {};
    for (const [key, inp] of this.cueInputs) {
      const val = inp.value.trim();
      if (val) nextChannelMap[key] = val;
    }
    if (Object.keys(nextChannelMap).length > 0) {
      (manifest as Record<string, unknown>)[this.activeChannel] = nextChannelMap;
    } else {
      delete (manifest as Record<string, unknown>)[this.activeChannel];
    }
    const res = this.session.dispatch({ type: 'set_audio_manifest', manifest, merge: false });
    this.applyResult(res, `已批次套用 ${this.activeChannel.toUpperCase()} 音訊清單`);
  }

  private handlePreviewCue(channel: EcsAudioChannel, key: string): void {
    if (channel === 'sfx') {
      const sfxKey = ECS_AUDIO_SFX_KEYS.find((k) => k === key);
      if (sfxKey) this.host.previewAudioSfx(sfxKey);
    } else if (channel === 'bgm') {
      const bgmKey = ECS_AUDIO_BGM_KEYS.find((k) => k === key);
      if (bgmKey) this.host.previewAudioBgm(bgmKey);
    } else {
      const tacKey = ECS_AUDIO_TACTILE_KEYS.find((k) => k === key);
      if (tacKey) this.host.playTactile(tacKey, 'down');
    }
    this.setNotice(`已觸發試聽 ${channel}.${key}（若尚未設定或 URL 無法存取將靜音降級）。`);
  }

  private handleUndo(): void {
    const res = this.session.undo();
    if (res.ok) { this.clearError(); this.setNotice(`已復原上一步音訊變更（修訂 #${res.revision}）`); this.syncFromSession(); }
  }

  private handleRedo(): void {
    const res = this.session.redo();
    if (res.ok) { this.clearError(); this.setNotice(`已重做音訊變更（修訂 #${res.revision}）`); this.syncFromSession(); }
  }

  private setNotice(msg: string): void { this.noticeEl.textContent = msg; this.noticeEl.hidden = !msg; }
  private setError(msg: string): void { this.errorEl.textContent = msg; this.errorEl.hidden = !msg; }
  private clearError(): void { this.errorEl.textContent = ''; this.errorEl.hidden = true; }

  public destroy(): void {
    this.destroyed = true;
    this.ac.abort();
    this.element.remove();
  }
}
