import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

interface DeviceInfo {
  kind: 'simulator' | 'physical';
  udid: string;
  name: string;
  state: string;
  runtime: string;
  logicalWidth: number;
  logicalHeight: number;
  scale: number;
}

interface CacheStats {
  cacheDir: string;
  totalBytes: number;
  fileCount: number;
  breakdown: { screenshots: number; ocr: number; logs: number; temp: number };
}

interface StreamStatus {
  state: 'streaming' | 'idle' | 'stopped' | 'error';
  engine: string;
  httpOrigin: string;
  wsOrigin: string;
  streamUrl: string;
  activeDevice: DeviceInfo | null;
  activeProcesses: string[];
  cache: CacheStats;
  wda: { connected: boolean; udid?: string; deviceName?: string; wdaPort: number; error?: string };
  logsStreaming: boolean;
  autoSyncClipboard: boolean;
  appearance?: 'dark' | 'light' | null;
  manuallyStopped: boolean;
  metrics?: { fps: number; avgFrameBytes: number; sentFrames: number; skippedStaticFrames: number; savedBytes: number };
  lastError?: string;
}

interface AgentActionEvent {
  id: string;
  kind: 'tap' | 'swipe' | 'type' | 'button';
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  label?: string;
  method?: string;
  ts: number;
}

interface StopCleanResult {
  stoppedProcesses: string[];
  freedBytes: number;
  deletedFiles: number;
  simulatorShutdown: boolean;
  message: string;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const ICON_PHONE =
  '<svg class="ic-lg" viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="3"/><line x1="10" y1="18" x2="14" y2="18"/></svg>';
const ICON_POWER =
  '<svg class="ic-lg" viewBox="0 0 24 24"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>';
const ICON_SYNC =
  '<svg class="ic-lg" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';

const elStatusDot = $<HTMLSpanElement>('status-dot');
const elDeviceSelect = $<HTMLSelectElement>('device-select');
const elBtnRefresh = $<HTMLButtonElement>('btn-refresh');
const elBtnStopClean = $<HTMLButtonElement>('btn-stop-clean');
const elBtnStopMenu = $<HTMLButtonElement>('btn-stop-menu');
const elStopMenu = $<HTMLDivElement>('stop-menu');
const elOptStopCleanOnly = $<HTMLButtonElement>('opt-stop-clean-only');
const elOptShutdownClean = $<HTMLButtonElement>('opt-shutdown-clean');
const elDropdownCacheMeta = $<HTMLDivElement>('dropdown-cache-meta');

const elToast = $<HTMLDivElement>('toast');
const elStageWrap = $<HTMLElement>('stage-wrap');
const elPhoneFrame = $<HTMLDivElement>('phone-frame');
const elScreenBox = $<HTMLDivElement>('screen-box');
const elLiveCanvas = $<HTMLCanvasElement>('live-canvas');
const canvasCtx = elLiveCanvas.getContext('2d', { alpha: false, desynchronized: true });
const elLiveImg = $<HTMLImageElement>('live-img');
const elCursorLayer = document.getElementById('cursor-layer') as unknown as SVGSVGElement;
const elImeProxy = $<HTMLInputElement>('ime-proxy');
const elPickBanner = $<HTMLDivElement>('pick-banner');
const elBtnPickCancel = $<HTMLButtonElement>('btn-pick-cancel');
const elIdleOverlay = $<HTMLDivElement>('idle-overlay');
const elIdleIcon = $<HTMLDivElement>('idle-icon');
const elIdleTitle = $<HTMLDivElement>('idle-title');
const elIdleSub = $<HTMLDivElement>('idle-sub');
const elBtnResume = $<HTMLButtonElement>('btn-resume');
const elBtnBootSim = $<HTMLButtonElement>('btn-boot-sim');

// Tier 1 & Tier 2
const elStagedWrap = $<HTMLDivElement>('staged-wrap');
const elStagedPopover = $<HTMLDivElement>('staged-popover');
const elStagedPopoverTitle = $<HTMLSpanElement>('staged-popover-title');
const elStagedList = $<HTMLUListElement>('staged-list');
const elBtnPopoverClear = $<HTMLButtonElement>('btn-popover-clear');
const elStagedBar = $<HTMLDivElement>('staged-bar');
const elStagedCount = $<HTMLSpanElement>('staged-count');
const elBtnClearStaged = $<HTMLButtonElement>('btn-clear-staged');
const elBtnAttachShot = $<HTMLButtonElement>('btn-attach-shot');
const elBtnPick = $<HTMLButtonElement>('btn-pick');
const elBtnHome = $<HTMLButtonElement>('btn-home');
const elBtnLock = $<HTMLButtonElement>('btn-lock');
const elBtnRotate = $<HTMLButtonElement>('btn-rotate');
const elBtnShake = $<HTMLButtonElement>('btn-shake');

// Tier 3 Tabs & Drawers
const elTabEnv = $<HTMLButtonElement>('tab-env');
const elTabLogs = $<HTMLButtonElement>('tab-logs');
const elTabView = $<HTMLButtonElement>('tab-view');

const elDrawerEnv = $<HTMLElement>('drawer-env');
const elDrawerLogs = $<HTMLElement>('drawer-logs');
const elDrawerView = $<HTMLElement>('drawer-view');

// Auto-sync clipboard & touch trail controls (inside View & Settings drawer)
const elTrailAi = $<HTMLButtonElement>('trail-ai');
const elTrailAll = $<HTMLButtonElement>('trail-all');
const elTrailOff = $<HTMLButtonElement>('trail-off');
const elBtnAutosyncOn = $<HTMLButtonElement>('btn-autosync-on');
const elBtnAutosyncOff = $<HTMLButtonElement>('btn-autosync-off');

// Drawer 2: Appearance & Environment
const elBtnAppearanceLight = $<HTMLButtonElement>('btn-appearance-light');
const elBtnAppearanceDark = $<HTMLButtonElement>('btn-appearance-dark');
const elBtnSbClean = $<HTMLButtonElement>('btn-sb-clean');
const elBtnSbClear = $<HTMLButtonElement>('btn-sb-clear');
const elSelectFontSize = $<HTMLSelectElement>('select-font-size');
const elBtnApplyFont = $<HTMLButtonElement>('btn-apply-font');
const elInputDeeplink = $<HTMLInputElement>('input-deeplink');
const elBtnOpenUrl = $<HTMLButtonElement>('btn-open-url');
const elInputPushBundle = $<HTMLInputElement>('input-push-bundle');
const elInputPushBody = $<HTMLInputElement>('input-push-body');
const elBtnSendPush = $<HTMLButtonElement>('btn-send-push');

// Drawer 3: Logs
const elInputLogProcess = $<HTMLInputElement>('input-log-process');
const elInputLogFilter = $<HTMLInputElement>('input-log-filter');
const elBtnLogStream = $<HTMLButtonElement>('btn-log-stream');
const elBtnLogClear = $<HTMLButtonElement>('btn-log-clear');
const elLogOutput = $<HTMLPreElement>('log-output');

// Drawer 4: View & USB Physical Device
const elSizeFit = $<HTMLButtonElement>('size-fit');
const elSizeS = $<HTMLButtonElement>('size-s');
const elSizeM = $<HTMLButtonElement>('size-m');
const elSizeL = $<HTMLButtonElement>('size-l');
const elBtnZoomOut = $<HTMLButtonElement>('btn-zoom-out');
const elBtnZoomIn = $<HTMLButtonElement>('btn-zoom-in');
const elZoomLabel = $<HTMLSpanElement>('zoom-label');
const elFrameShell = $<HTMLButtonElement>('frame-shell');
const elFrameBezel = $<HTMLButtonElement>('frame-bezel');
const elFrameNone = $<HTMLButtonElement>('frame-none');
const elBtnRotateLeft = $<HTMLButtonElement>('btn-rotate-left');
const elBtnRotateRight = $<HTMLButtonElement>('btn-rotate-right');
const elWdaStatusText = $<HTMLSpanElement>('wda-status-text');
const elBtnWdaConnect = $<HTMLButtonElement>('btn-wda-connect');
const elBtnWdaDisconnect = $<HTMLButtonElement>('btn-wda-disconnect');

const elFooterDevice = $<HTMLSpanElement>('footer-device');
const elFooterStats = $<HTMLSpanElement>('footer-stats');

const app = new App({ name: 'agy-ios', version: '1.0.0' }, {});

let currentStatus: StreamStatus | null = null;
let allDevices: { simulators: DeviceInfo[]; physical: DeviceInfo[]; activeUdid: string | null } = {
  simulators: [],
  physical: [],
  activeUdid: null,
};
let ws: WebSocket | null = null;
let pendingFrameBlob: Blob | null = null;
let decodingFrame = false;
let receivedBinaryFrame = false;
let binaryFallbackTimer: number | null = null;
let fallbackPollTimer: number | null = null;
let statusPollTimer: number | null = null;
let useMcpFrameFallback = false;
let pickMode = false;
let pendingSelectedUdid: string | null = null;
let lastStopMessage: string | null = null;
let uiStateEpoch = 0;
let stoppingInProgress = false;
let hasHydratedFromServer = false;
let logRenderScheduled = false;
let toastTimer: number | null = null;
let logBuffer: string[] = [];

type StagedContextBlock = {
  type: 'resource_link';
  uri: string;
  name: string;
  title: string;
  description?: string;
  mimeType: string;
};

interface StagedItem {
  id: string;
  kind: 'screenshot' | 'component';
  displayTitle: string;
  fullLabel?: string;
  metaText: string;
  thumbDataUrl?: string;
  block: StagedContextBlock;
}

const ICON_CAMERA_SM =
  '<svg class="ic" viewBox="0 0 24 24"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';
const ICON_PICK_SM =
  '<svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>';
const ICON_CLOSE_XS =
  '<svg class="ic-xs" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

let stagedItems: StagedItem[] = [];
const MAX_STAGED_ITEMS = 12;
let stagedPopoverPinned = false;
let stagedHoverCloseTimer: number | null = null;
let stagedSeq = 0;

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen)}…`;
}

function captureLiveThumbDataUrl(): string | undefined {
  try {
    if (receivedBinaryFrame && elLiveCanvas.width > 0 && elLiveCanvas.height > 0) {
      const thumbW = 48;
      const thumbH = Math.max(48, Math.min(104, Math.round((elLiveCanvas.height / elLiveCanvas.width) * thumbW)));
      const off = document.createElement('canvas');
      off.width = thumbW;
      off.height = thumbH;
      const ctx = off.getContext('2d');
      if (ctx) {
        ctx.drawImage(elLiveCanvas, 0, 0, thumbW, thumbH);
        return off.toDataURL('image/jpeg', 0.62);
      }
    }
  } catch {
    // ignore canvas capture failure
  }
  return undefined;
}

function setStagedPopoverOpen(open: boolean) {
  if (!open || stagedItems.length === 0) {
    elStagedPopover.classList.add('hidden');
    elStagedWrap.classList.remove('open');
    return;
  }
  elStagedPopover.classList.remove('hidden');
  elStagedWrap.classList.add('open');
}

function cancelStagedHoverClose() {
  if (stagedHoverCloseTimer !== null) {
    window.clearTimeout(stagedHoverCloseTimer);
    stagedHoverCloseTimer = null;
  }
}

function scheduleStagedHoverClose() {
  cancelStagedHoverClose();
  if (stagedPopoverPinned) return;
  stagedHoverCloseTimer = window.setTimeout(() => {
    stagedHoverCloseTimer = null;
    if (!stagedPopoverPinned) setStagedPopoverOpen(false);
  }, 150);
}

function renderStagedBar() {
  if (stagedItems.length === 0) {
    stagedPopoverPinned = false;
    setStagedPopoverOpen(false);
    elStagedWrap.classList.add('hidden');
    elStagedList.innerHTML = '';
    return;
  }
  elStagedWrap.classList.remove('hidden');
  const latest = stagedItems[stagedItems.length - 1]?.displayTitle ?? '';
  elStagedCount.textContent =
    stagedItems.length === 1
      ? `已附带 1 项：${latest}`
      : `已附带 ${stagedItems.length} 项（最新：${latest}）`;
  elStagedPopoverTitle.textContent = `已附带附件 (${stagedItems.length}/${MAX_STAGED_ITEMS})`;

  elStagedList.innerHTML = '';
  stagedItems.forEach((item, idx) => {
    const li = document.createElement('li');
    li.className = 'staged-item';

    const thumb = document.createElement('div');
    thumb.className = 'staged-thumb';
    if (item.thumbDataUrl) {
      const img = document.createElement('img');
      img.src = item.thumbDataUrl;
      img.alt = item.displayTitle;
      thumb.appendChild(img);
    } else {
      thumb.innerHTML = item.kind === 'component' ? ICON_PICK_SM : ICON_CAMERA_SM;
    }

    const body = document.createElement('div');
    body.className = 'staged-item-body';

    const titleEl = document.createElement('div');
    titleEl.className = 'staged-item-title';
    titleEl.textContent = `${idx + 1}. ${item.displayTitle}`;
    titleEl.title = item.fullLabel ? `${item.fullLabel} (${item.block.name})` : item.block.title;

    const metaEl = document.createElement('div');
    metaEl.className = 'staged-item-meta';

    const badge = document.createElement('span');
    badge.className = `staged-kind-badge ${item.kind}`;
    badge.textContent = item.kind === 'component' ? '组件' : '截屏';

    const metaSpan = document.createElement('span');
    metaSpan.textContent = item.metaText;
    metaSpan.title = item.metaText;

    metaEl.appendChild(badge);
    metaEl.appendChild(metaSpan);
    body.appendChild(titleEl);
    body.appendChild(metaEl);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'staged-remove-btn';
    removeBtn.setAttribute('aria-label', `删除 ${item.displayTitle}`);
    removeBtn.title = '从状态栏与对话框同步移除此项';
    removeBtn.innerHTML = ICON_CLOSE_XS;
    removeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void removeStagedItemById(item.id);
    });

    li.appendChild(thumb);
    li.appendChild(body);
    li.appendChild(removeBtn);
    elStagedList.appendChild(li);
  });
}

async function syncStagedContextToHost(): Promise<boolean> {
  const caps = app.getHostCapabilities();
  if (!caps?.updateModelContext) return false;
  await app.updateModelContext({ content: stagedItems.map((i) => i.block) });
  return true;
}

async function appendStagedItem(
  itemInput: Omit<StagedItem, 'id'>,
): Promise<boolean> {
  const caps = app.getHostCapabilities();
  if (!caps?.updateModelContext) return false;
  const prev = stagedItems.slice();
  const nextItem: StagedItem = { ...itemInput, id: `st_${++stagedSeq}_${Date.now()}` };
  stagedItems.push(nextItem);
  if (stagedItems.length > MAX_STAGED_ITEMS) {
    stagedItems = stagedItems.slice(-MAX_STAGED_ITEMS);
  }
  try {
    await syncStagedContextToHost();
    renderStagedBar();
    return true;
  } catch (err) {
    stagedItems = prev;
    renderStagedBar();
    throw err;
  }
}

async function removeStagedItemById(id: string): Promise<void> {
  const idx = stagedItems.findIndex((item) => item.id === id);
  if (idx < 0) return;
  const prev = stagedItems.slice();
  const removed = stagedItems[idx];
  stagedItems = stagedItems.filter((item) => item.id !== id);
  renderStagedBar();
  try {
    await syncStagedContextToHost();
    showToast(
      stagedItems.length === 0
        ? `已移除「${removed.displayTitle}」，对话框附件已清空`
        : `已同步移除「${removed.displayTitle}」（剩余 ${stagedItems.length} 项）`,
      'info',
      2400,
    );
  } catch (err) {
    stagedItems = prev;
    renderStagedBar();
    showToast(`移除附件失败: ${String(err)}`, 'error');
  }
}

async function clearStagedContext(silent = false): Promise<void> {
  stagedItems = [];
  stagedPopoverPinned = false;
  renderStagedBar();
  const caps = app.getHostCapabilities();
  if (caps?.updateModelContext) {
    await app.updateModelContext({ content: [] }).catch(() => undefined);
  }
  if (!silent) {
    showToast('已清空附带到对话框的截屏与组件', 'info', 2000);
  }
}

/**
 * Unified MCP tool caller that ALWAYS inspects `res.isError` (MCP SDK resolves Promises even on tool errors!)
 * and translates host MCP server lifecycle errors into actionable Chinese prompts.
 */
async function callToolChecked(name: string, args: Record<string, unknown> = {}) {
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res.isError) {
      const txt = res.content?.find((c) => c.type === 'text') as { text?: string } | undefined;
      const msg = (txt?.text || `Tool ${name} failed`).replace(/^Error:\s*/i, '');
      throw new Error(msg);
    }
    return res;
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    if (raw.includes('MCP_SERVER_STATUS_ERROR') || raw.includes('is not ready')) {
      throw new Error('插件后台 MCP 服务未就绪或已断开，请关闭并重开右侧 iOS Simulator 面板（或在 MCP Servers 设置中重启 agy-ios）');
    }
    throw err;
  }
}

const DEVICE_LIVE_CONTROLS: HTMLButtonElement[] = [
  elBtnAttachShot,
  elBtnPick,
  elBtnHome,
  elBtnLock,
  elBtnRotate,
  elBtnShake,
  elBtnAppearanceLight,
  elBtnAppearanceDark,
  elBtnSbClean,
  elBtnSbClear,
  elBtnApplyFont,
  elBtnOpenUrl,
  elBtnSendPush,
  elBtnRotateLeft,
  elBtnRotateRight,
];

function syncLiveControls(isLive: boolean) {
  for (const btn of DEVICE_LIVE_CONTROLS) {
    btn.disabled = !isLive;
  }
  if (!isLive && pickMode) {
    setPickMode(false);
  }
}

type SizeMode = 'fit' | 's' | 'm' | 'l' | 'zoom';
type FrameStyle = 'shell' | 'bezel' | 'none';
type TrailMode = 'ai' | 'all' | 'off';
let sizeMode: SizeMode = 'fit';
let zoomPct = 100;
let frameStyle: FrameStyle = 'shell';
let trailMode: TrailMode = 'ai';

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function showToast(message: string, tone: 'info' | 'success' | 'error' = 'info', durationMs = 4000) {
  elToast.textContent = message;
  elToast.className = `toast ${tone}`;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    elToast.classList.add('hidden');
  }, durationMs);
}

function setPickMode(enabled: boolean) {
  pickMode = enabled;
  elBtnPick.classList.toggle('active', enabled);
  elScreenBox.classList.toggle('pick-mode', enabled);
  elPickBanner.classList.toggle('hidden', !enabled);
}

function applyViewportSizing() {
  const lw = currentStatus?.activeDevice?.logicalWidth || 402;
  const lh = currentStatus?.activeDevice?.logicalHeight || 874;
  elPhoneFrame.style.aspectRatio = `${lw} / ${lh}`;
  elPhoneFrame.classList.toggle('is-landscape', lw > lh);

  [elSizeFit, elSizeS, elSizeM, elSizeL].forEach((b) => b.classList.remove('active'));
  if (sizeMode === 'fit') {
    elSizeFit.classList.add('active');
    elStageWrap.className = 'stage-wrap mode-fit';
    // Exact mathematical fit for BOTH portrait AND landscape inside any side-pane rectangle
    const availW = Math.max(120, elStageWrap.clientWidth - 20);
    const availH = Math.max(160, elStageWrap.clientHeight - 24);
    const scale = Math.min(availW / lw, availH / lh);
    elPhoneFrame.style.width = `${Math.floor(lw * scale)}px`;
    elPhoneFrame.style.height = `${Math.floor(lh * scale)}px`;
    elZoomLabel.textContent = '自适应';
  } else {
    elStageWrap.className = 'stage-wrap mode-fixed';
    let targetW = Math.round((lw * zoomPct) / 100);
    if (sizeMode === 's') {
      elSizeS.classList.add('active');
      targetW = lw > lh ? 320 : 240;
      elZoomLabel.textContent = '小';
    } else if (sizeMode === 'm') {
      elSizeM.classList.add('active');
      targetW = lw > lh ? 420 : 310;
      elZoomLabel.textContent = '中';
    } else if (sizeMode === 'l') {
      elSizeL.classList.add('active');
      targetW = lw > lh ? 540 : 390;
      elZoomLabel.textContent = '大';
    } else {
      elZoomLabel.textContent = `${zoomPct}%`;
    }
    elPhoneFrame.style.width = `${targetW}px`;
    elPhoneFrame.style.height = `${Math.round((targetW * lh) / lw)}px`;
  }
}

new ResizeObserver(() => {
  if (sizeMode === 'fit') applyViewportSizing();
}).observe(elStageWrap);

function applyFrameStyle(next: FrameStyle) {
  frameStyle = next;
  elPhoneFrame.classList.remove('style-shell', 'style-bezel', 'style-none');
  elPhoneFrame.classList.add(`style-${next}`);
  elFrameShell.classList.toggle('active', next === 'shell');
  elFrameBezel.classList.toggle('active', next === 'bezel');
  elFrameNone.classList.toggle('active', next === 'none');
}

function applyTrailMode(next: TrailMode) {
  trailMode = next;
  elTrailAi.classList.toggle('active', next === 'ai');
  elTrailAll.classList.toggle('active', next === 'all');
  elTrailOff.classList.toggle('active', next === 'off');
  if (next === 'off') {
    elCursorLayer.innerHTML = '';
  }
}

function setIdleState(mode: 'stopped' | 'stopping' | 'no-device' | 'connecting' | 'live', detail?: string) {
  if (mode === 'live') {
    elStatusDot.className = 'status-dot streaming';
    elIdleOverlay.classList.add('hidden');
    syncLiveControls(true);
    if (receivedBinaryFrame) {
      elLiveCanvas.classList.remove('hidden');
      elLiveImg.classList.add('hidden');
    } else {
      elLiveImg.classList.remove('hidden');
      elLiveCanvas.classList.add('hidden');
    }
    return;
  }

  syncLiveControls(false);
  elIdleOverlay.classList.remove('hidden');
  elLiveCanvas.classList.add('hidden');
  elLiveImg.classList.add('hidden');
  elLiveImg.removeAttribute('src');
  receivedBinaryFrame = false;
  pendingFrameBlob = null;

  if (mode === 'stopping') {
    elStatusDot.className = 'status-dot stopping';
    elIdleIcon.innerHTML = ICON_POWER;
    elIdleTitle.textContent = '正在关闭并清理缓存…';
    elIdleSub.textContent = detail || '正在停止后台推流与模拟器进程，马上完成';
    elBtnResume.classList.add('hidden');
    elBtnBootSim.classList.add('hidden');
  } else if (mode === 'stopped') {
    elStatusDot.className = 'status-dot stopped';
    const picked = [...allDevices.simulators, ...allDevices.physical].find(
      (d) => d.udid === (pendingSelectedUdid || elDeviceSelect.value),
    );
    elIdleIcon.innerHTML = ICON_POWER;
    if (picked) {
      const running = picked.state === 'Booted' || picked.state === 'Connected';
      elIdleTitle.textContent = running
        ? `已暂停 · ${picked.name}`
        : `已关闭 · ${picked.name}`;
      elIdleSub.textContent = detail || '所有后台进程已停止、缓存已清空。切换设备不会自动启动，需手动点击下方按钮。';
      elBtnResume.innerHTML = `<svg class="ic" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"/></svg><span>${running ? `连接 ${picked.name}` : `启动 ${picked.name}`}</span>`;
    } else {
      elIdleTitle.textContent = '已关闭模拟器并清理缓存';
      elIdleSub.textContent = detail || '所有运行中的模拟器与后台进程已退出，缓存已清空。需要时请手动点击下方启动。';
      elBtnResume.innerHTML = '<svg class="ic" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"/></svg><span>启动并连接模拟器</span>';
    }
    elBtnResume.classList.remove('hidden');
    elBtnBootSim.classList.add('hidden');
  } else if (mode === 'no-device') {
    elStatusDot.className = 'status-dot idle';
    const picked = allDevices.simulators.find((d) => d.udid === (pendingSelectedUdid || elDeviceSelect.value));
    elIdleIcon.innerHTML = ICON_PHONE;
    elIdleTitle.textContent = picked ? `未运行 · ${picked.name}` : '当前没有运行中的模拟器';
    elIdleSub.textContent = detail || '点击下方按钮显式启动选中的模拟器，切换下拉框不会自动启动。';
    elBtnResume.classList.add('hidden');
    elBtnBootSim.classList.remove('hidden');
    elBtnBootSim.textContent = picked ? `启动 ${picked.name}` : '启动默认 iPhone 模拟器';
  } else {
    elStatusDot.className = 'status-dot connecting';
    elIdleIcon.innerHTML = ICON_SYNC;
    elIdleTitle.textContent = '正在建立实时画面流…';
    elIdleSub.textContent = detail || '正在连接到本机 iOS Simulator';
    elBtnResume.classList.add('hidden');
    elBtnBootSim.classList.add('hidden');
  }
}

function stopFallbackPolling() {
  if (fallbackPollTimer !== null) {
    window.clearInterval(fallbackPollTimer);
    fallbackPollTimer = null;
  }
  if (binaryFallbackTimer !== null) {
    window.clearTimeout(binaryFallbackTimer);
    binaryFallbackTimer = null;
  }
}

function startFallbackPolling() {
  stopFallbackPolling();
  useMcpFrameFallback = true;
  let busy = false;
  const tick = async () => {
    if (busy || stoppingInProgress || currentStatus?.manuallyStopped) return;
    const epoch = uiStateEpoch;
    busy = true;
    try {
      const res = await app.callServerTool({ name: 'ios_app_frame', arguments: {} });
      if (epoch !== uiStateEpoch || stoppingInProgress || currentStatus?.manuallyStopped) return;
      const sc = res.structuredContent as { frame?: { base64: string; mimeType: string } | null } | undefined;
      if (sc?.frame?.base64) {
        elLiveImg.src = `data:${sc.frame.mimeType};base64,${sc.frame.base64}`;
        setIdleState('live');
      }
    } catch {
      // ignore transient poll error
    } finally {
      busy = false;
    }
  };
  void tick();
  fallbackPollTimer = window.setInterval(() => void tick(), 350);
}

/**
 * Hardware-accelerated binary frame decoder with automatic stale-frame dropping (always 1-frame latency).
 */
async function pumpCanvasFrames() {
  if (decodingFrame) return;
  decodingFrame = true;
  try {
    while (pendingFrameBlob) {
      const blob = pendingFrameBlob;
      pendingFrameBlob = null;
      const epoch = uiStateEpoch;
      if (stoppingInProgress || currentStatus?.manuallyStopped) break;
      const bitmap = await createImageBitmap(blob);
      // Re-check epoch AFTER async decode so a late frame never flips a stopped UI back to green/live!
      if (epoch !== uiStateEpoch || stoppingInProgress || currentStatus?.manuallyStopped) {
        bitmap.close();
        break;
      }
      if (canvasCtx) {
        if (elLiveCanvas.width !== bitmap.width || elLiveCanvas.height !== bitmap.height) {
          elLiveCanvas.width = bitmap.width;
          elLiveCanvas.height = bitmap.height;
        }
        canvasCtx.drawImage(bitmap, 0, 0);
      }
      bitmap.close();
      if (!receivedBinaryFrame) {
        receivedBinaryFrame = true;
        if (binaryFallbackTimer !== null) {
          window.clearTimeout(binaryFallbackTimer);
          binaryFallbackTimer = null;
        }
        stopFallbackPolling();
        setIdleState('live');
      }
    }
  } catch {
    // ignore corrupt frame
  } finally {
    decodingFrame = false;
    if (pendingFrameBlob && !stoppingInProgress && !currentStatus?.manuallyStopped) {
      void pumpCanvasFrames();
    }
  }
}

/**
 * Sub-millisecond loopback WebSocket input fast-path (bypasses MCP JSON-RPC round-trip),
 * with transparent MCP tool fallback when WS is unavailable.
 */
function sendFastInput(wsPayload: Record<string, unknown>, mcpFallbackArgs: Record<string, unknown>) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(wsPayload));
    return;
  }
  void app.callServerTool({ name: 'ios_app_touch', arguments: mcpFallbackArgs }).catch(() => undefined);
}

function connectStream(status: StreamStatus) {
  if (status.manuallyStopped) {
    stopFallbackPolling();
    setIdleState('stopped');
    return;
  }
  if (!status.activeDevice) {
    stopFallbackPolling();
    setIdleState('no-device');
    return;
  }

  const lw = status.activeDevice.logicalWidth || 402;
  const lh = status.activeDevice.logicalHeight || 874;
  elCursorLayer.setAttribute('viewBox', `0 0 ${lw} ${lh}`);
  applyViewportSizing();

  if (status.wsOrigin && (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING)) {
    try {
      ws = new WebSocket(`${status.wsOrigin}/ws`);
      ws.binaryType = 'blob';
      ws.onmessage = (ev) => {
        if (stoppingInProgress || currentStatus?.manuallyStopped) {
          if (ev.data instanceof Blob) return;
        }
        if (ev.data instanceof Blob) {
          // Ignore frames if user explicitly selected a different (shutdown) device in dropdown
          if (pendingSelectedUdid && currentStatus?.activeDevice && pendingSelectedUdid !== currentStatus.activeDevice.udid) {
            return;
          }
          pendingFrameBlob = ev.data;
          void pumpCanvasFrames();
          return;
        }
        try {
          const msg = JSON.parse(String(ev.data)) as { type: string; data: unknown };
          if (msg.type === 'status') {
            if (stoppingInProgress) return;
            applyStatus(msg.data as StreamStatus, false);
          } else if (msg.type === 'agent_action') {
            renderAgentCursor(msg.data as AgentActionEvent);
          } else if (msg.type === 'log_line') {
            appendLogLines([(msg.data as { line: string }).line]);
          } else if (msg.type === 'log_batch') {
            appendLogLines((msg.data as { lines: string[] }).lines ?? []);
          } else if (msg.type === 'stop_clean_result') {
            const res = msg.data as StopCleanResult;
            showToast(res.message, 'success', 5500);
          }
        } catch {
          // ignore
        }
      };
      ws.onerror = () => {
        if (!currentStatus?.manuallyStopped && !receivedBinaryFrame) {
          startFallbackPolling();
        }
      };
    } catch {
      ws = null;
    }
  }

  // Give binary WS 4s to deliver first frame; otherwise fallback to HTTP MJPEG / MCP frame polling
  if (!receivedBinaryFrame && binaryFallbackTimer === null) {
    binaryFallbackTimer = window.setTimeout(() => {
      binaryFallbackTimer = null;
      if (receivedBinaryFrame || currentStatus?.manuallyStopped) return;
      if (useMcpFrameFallback || !status.streamUrl) {
        startFallbackPolling();
        return;
      }
      elLiveImg.onload = () => setIdleState('live');
      elLiveImg.onerror = () => {
        if (!currentStatus?.manuallyStopped) startFallbackPolling();
      };
      elLiveImg.src = `${status.streamUrl}?t=${Date.now()}`;
    }, 4000);
  }
}

function applyDevices(devices: { simulators: DeviceInfo[]; physical: DeviceInfo[]; activeUdid: string | null }) {
  allDevices = devices;
  elDeviceSelect.innerHTML = '';

  const booted = devices.simulators.filter((s) => s.state === 'Booted');
  const others = devices.simulators.filter((s) => s.state !== 'Booted');

  const selectedValue = pendingSelectedUdid || devices.activeUdid || '';
  const addGroup = (label: string, items: DeviceInfo[]) => {
    if (items.length === 0) return;
    const grp = document.createElement('optgroup');
    grp.label = label;
    for (const d of items) {
      const opt = document.createElement('option');
      opt.value = d.udid;
      const prefix = d.state === 'Booted' || d.state === 'Connected' ? '[运行中] ' : '';
      opt.textContent = `${prefix}${d.name} (${d.runtime})`;
      if (d.udid === selectedValue) opt.selected = true;
      grp.appendChild(opt);
    }
    elDeviceSelect.appendChild(grp);
  };

  addGroup('已启动模拟器', booted);
  addGroup('USB 真机', devices.physical);
  addGroup('已关闭 / 可用模拟器', others.slice(0, 15));

  if (elDeviceSelect.options.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '无可用 iOS 设备';
    elDeviceSelect.appendChild(opt);
  }
}

function applyStatus(status: StreamStatus, triggerStream = true) {
  currentStatus = status;

  // Keep status dot strictly aligned with actual stopped/live state
  elStatusDot.className = `status-dot ${status.manuallyStopped ? 'stopped' : status.state}`;
  elFooterDevice.textContent = status.activeDevice
    ? `${status.activeDevice.name} · ${status.activeDevice.logicalWidth}×${status.activeDevice.logicalHeight}pt`
    : '未连接设备';

  const procCount = status.activeProcesses.length;
  elFooterStats.textContent = `缓存 ${fmtBytes(status.cache.totalBytes)} (${status.cache.fileCount}) · ${procCount} 进程`;
  elDropdownCacheMeta.textContent = `当前缓存：${fmtBytes(status.cache.totalBytes)}（${status.cache.fileCount} 个文件）· 活跃进程：${procCount}`;

  if (status.wda.connected) {
    elWdaStatusText.textContent = `已连接 ${status.wda.deviceName ?? status.wda.udid} (:${status.wda.wdaPort})`;
    elBtnWdaConnect.classList.add('hidden');
    elBtnWdaDisconnect.classList.remove('hidden');
  } else {
    elWdaStatusText.textContent = status.wda.error ? `未连接（${status.wda.error.slice(0, 48)}）` : '未连接 USB 真机';
    elBtnWdaConnect.classList.remove('hidden');
    elBtnWdaDisconnect.classList.add('hidden');
  }

  elBtnLogStream.textContent = status.logsStreaming ? '停止监听' : '开始监听';
  elBtnAutosyncOn.classList.toggle('active', status.autoSyncClipboard !== false);
  elBtnAutosyncOff.classList.toggle('active', status.autoSyncClipboard === false);
  if (status.appearance === 'dark') {
    elBtnAppearanceDark.classList.add('active');
    elBtnAppearanceLight.classList.remove('active');
  } else if (status.appearance === 'light') {
    elBtnAppearanceLight.classList.add('active');
    elBtnAppearanceDark.classList.remove('active');
  }
  applyViewportSizing();

  if (status.manuallyStopped) {
    stopFallbackPolling();
    setIdleState('stopped', lastStopMessage ?? undefined);
  } else {
    lastStopMessage = null;
    if (triggerStream) connectStream(status);
  }
}

function renderAgentCursor(ev: AgentActionEvent) {
  const isUser = ev.method === 'user';
  if (trailMode === 'off') return;
  if (trailMode === 'ai' && isUser) return;

  const ns = 'http://www.w3.org/2000/svg';
  const g = document.createElementNS(ns, 'g');
  const color = isUser ? '#38bdf8' : '#f43f5e';

  if (ev.kind === 'tap' && typeof ev.x === 'number' && typeof ev.y === 'number') {
    const ring = document.createElementNS(ns, 'circle');
    ring.setAttribute('cx', String(ev.x));
    ring.setAttribute('cy', String(ev.y));
    ring.setAttribute('r', '8');
    ring.setAttribute('fill', 'none');
    ring.setAttribute('stroke', color);
    ring.setAttribute('class', 'cursor-ripple');
    g.appendChild(ring);

    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', String(ev.x));
    dot.setAttribute('cy', String(ev.y));
    dot.setAttribute('r', '5');
    dot.setAttribute('fill', color);
    g.appendChild(dot);

    if (!isUser && ev.label) {
      const text = document.createElementNS(ns, 'text');
      text.setAttribute('x', String(Math.min(ev.x + 12, 260)));
      text.setAttribute('y', String(Math.max(ev.y - 10, 24)));
      text.setAttribute('fill', '#ffffff');
      text.setAttribute('font-size', '13');
      text.setAttribute('font-weight', '600');
      text.setAttribute('paint-order', 'stroke');
      text.setAttribute('stroke', '#0f172a');
      text.setAttribute('stroke-width', '4');
      text.textContent = `${ev.method ?? 'tap'}: ${ev.label.slice(0, 18)}`;
      g.appendChild(text);
    }
  } else if (
    ev.kind === 'swipe' &&
    typeof ev.x === 'number' &&
    typeof ev.y === 'number' &&
    typeof ev.x2 === 'number' &&
    typeof ev.y2 === 'number'
  ) {
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', String(ev.x));
    line.setAttribute('y1', String(ev.y));
    line.setAttribute('x2', String(ev.x2));
    line.setAttribute('y2', String(ev.y2));
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', '4');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-dasharray', '8 5');
    g.appendChild(line);

    const endDot = document.createElementNS(ns, 'circle');
    endDot.setAttribute('cx', String(ev.x2));
    endDot.setAttribute('cy', String(ev.y2));
    endDot.setAttribute('r', '6');
    endDot.setAttribute('fill', color);
    g.appendChild(endDot);
  }

  elCursorLayer.appendChild(g);
  window.setTimeout(() => {
    g.remove();
  }, 1600);
}

function appendLogLines(lines: string[]) {
  if (lines.length === 0) return;
  logBuffer.push(...lines);
  if (logBuffer.length > 300) {
    logBuffer = logBuffer.slice(-300);
  }
  if (!logRenderScheduled) {
    logRenderScheduled = true;
    window.requestAnimationFrame(() => {
      logRenderScheduled = false;
      renderLogs();
    });
  }
}

function renderLogs() {
  const filter = elInputLogFilter.value.trim().toLowerCase();
  const visible = filter ? logBuffer.filter((l) => l.toLowerCase().includes(filter)) : logBuffer;
  elLogOutput.textContent = visible.length > 0 ? visible.join('\n') : '(暂无匹配日志)';
  elLogOutput.scrollTop = elLogOutput.scrollHeight;
}

async function refreshStatus(manual = false) {
  const epoch = uiStateEpoch;
  if (manual) elBtnRefresh.classList.add('spinning');
  try {
    const res = await callToolChecked('ios_app_status', {});
    // Drop stale response if user clicked Stop / Start / Switch while this request was in flight
    if (epoch !== uiStateEpoch || stoppingInProgress) return;
    hasHydratedFromServer = true;
    const sc = res.structuredContent as {
      status?: StreamStatus;
      devices?: { simulators: DeviceInfo[]; physical: DeviceInfo[]; activeUdid: string | null };
    } | undefined;
    if (sc?.devices) applyDevices(sc.devices);
    if (sc?.status) applyStatus(sc.status, true);
    if (manual) showToast('设备与连接状态已刷新', 'info', 1800);
  } catch (err) {
    if (epoch === uiStateEpoch) {
      showToast(`刷新失败: ${String(err)}`, 'error');
    }
  } finally {
    if (manual) elBtnRefresh.classList.remove('spinning');
  }
}

async function performStopAndClean(shutdownSimulator: boolean) {
  elStopMenu.classList.add('hidden');
  const myEpoch = ++uiStateEpoch;
  stoppingInProgress = true;
  elBtnStopClean.disabled = true;

  // Remember currently viewed device so the dropdown stays on the same iPhone instead of jumping unexpectedly
  if (!pendingSelectedUdid && currentStatus?.activeDevice?.udid) {
    pendingSelectedUdid = currentStatus.activeDevice.udid;
  }

  // Instant optimistic UI update (< 16ms): kill local stream display, turn dot amber, clear running badges immediately!
  stopFallbackPolling();
  void clearStagedContext(true);
  if (currentStatus) {
    currentStatus = { ...currentStatus, state: 'stopped', manuallyStopped: true, activeProcesses: [] };
  }
  setIdleState('stopping', shutdownSimulator ? '正在关闭全部运行中的模拟器并清空缓存…' : '正在停止后台推流并清空缓存…');
  elFooterDevice.textContent = '已停止';
  elFooterStats.textContent = '缓存 0 B · 0 进程';
  if (shutdownSimulator && allDevices.simulators.length > 0) {
    applyDevices({
      simulators: allDevices.simulators.map((s) => ({ ...s, state: 'Shutdown' })),
      physical: allDevices.physical,
      activeUdid: null,
    });
  }

  try {
    const res = await callToolChecked('ios_stop_and_clean', { shutdownSimulator });
    if (myEpoch !== uiStateEpoch) return;
    const sc = res.structuredContent as (StopCleanResult & {
      status?: StreamStatus;
      devices?: { simulators: DeviceInfo[]; physical: DeviceInfo[]; activeUdid: string | null };
    }) | undefined;
    const msg = sc?.message || '已关闭并清理缓存';
    lastStopMessage = msg;
    stoppingInProgress = false;
    if (sc?.devices) applyDevices(sc.devices);
    if (sc?.status) {
      applyStatus(sc.status, false);
    } else {
      setIdleState('stopped', msg);
    }
    showToast(msg, 'success', 5500);
  } catch (err) {
    stoppingInProgress = false;
    showToast(`清理失败: ${String(err)}`, 'error');
    await refreshStatus();
  } finally {
    stoppingInProgress = false;
    elBtnStopClean.disabled = false;
  }
}

async function doRotate(direction: 'left' | 'right') {
  elBtnRotate.disabled = true;
  elBtnRotateLeft.disabled = true;
  elBtnRotateRight.disabled = true;
  showToast(direction === 'left' ? '正在向左旋转 90°…' : '正在向右旋转 90°…', 'info', 2000);
  try {
    await callToolChecked('ios_app_touch', { kind: 'rotate', direction });
    showToast(direction === 'left' ? '已向左旋转 90°' : '已向右旋转 90°', 'success', 2000);
    await refreshStatus();
  } catch (err) {
    showToast(String(err), 'error', 5500);
  } finally {
    const isLive = elIdleOverlay.classList.contains('hidden');
    elBtnRotate.disabled = !isLive;
    elBtnRotateLeft.disabled = !isLive;
    elBtnRotateRight.disabled = !isLive;
  }
}

// ---------------------------------------------------------------------------
// Direct Touch & Point-to-AI Element Selection
// ---------------------------------------------------------------------------
let pointerDownPos: { x: number; y: number; ts: number } | null = null;

function toLogicalCoords(ev: PointerEvent): { x: number; y: number } {
  const rect = elScreenBox.getBoundingClientRect();
  const lw = currentStatus?.activeDevice?.logicalWidth || 402;
  const lh = currentStatus?.activeDevice?.logicalHeight || 874;
  const normX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  const normY = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
  return {
    x: Math.round(normX * lw * 10) / 10,
    y: Math.round(normY * lh * 10) / 10,
  };
}

elScreenBox.addEventListener('pointerdown', (ev) => {
  if ((ev.target as HTMLElement)?.closest('#btn-pick-cancel')) return;
  if (!elIdleOverlay.classList.contains('hidden')) return;
  elScreenBox.setPointerCapture(ev.pointerId);
  const pt = toLogicalCoords(ev);
  pointerDownPos = { ...pt, ts: Date.now() };
});

elScreenBox.addEventListener('pointerup', async (ev) => {
  if (!pointerDownPos) return;
  const start = pointerDownPos;
  pointerDownPos = null;
  const end = toLogicalCoords(ev);
  const dist = Math.hypot(end.x - start.x, end.y - start.y);

  if (pickMode) {
    setPickMode(false);
    showToast('正在识别点击位置的组件并附带到对话框…', 'info', 2500);
    try {
      const res = await callToolChecked('ios_app_pick_element', { x: end.x, y: end.y });
      const sc = res.structuredContent as {
        x: number;
        y: number;
        node?: { ref: string; type: string; label?: string; identifier?: string; x: number; y: number; width: number; height: number } | null;
        ocrHit?: { text: string } | null;
        screenshotId: string;
        screenshotUri: string;
        fileName?: string;
        screenshotPath: string;
        summary?: string;
        device: DeviceInfo;
      } | undefined;
      if (sc) {
        const rawLabel = sc.node?.label || sc.node?.identifier || sc.ocrHit?.text || `(${sc.x}, ${sc.y})`;
        const shortLabel = truncateText(rawLabel, 16);
        const fileName = sc.fileName || sc.screenshotPath.split('/').pop() || `${sc.screenshotId}.jpg`;
        const pillTitle = shortLabel ? `${shortLabel} · ${fileName}` : fileName;
        const attached = await appendStagedItem({
          kind: 'component',
          displayTitle: pillTitle,
          fullLabel: rawLabel,
          metaText: `${fileName} · (${sc.x}, ${sc.y})`,
          thumbDataUrl: captureLiveThumbDataUrl(),
          block: {
            type: 'resource_link',
            uri: sc.screenshotUri,
            name: fileName,
            title: pillTitle,
            description: sc.summary || `Selected iOS element ${rawLabel} at (${sc.x}, ${sc.y})`,
            mimeType: 'image/jpeg',
          },
        });
        if (attached) {
          showToast(`已附带「${pillTitle}」（当前共 ${stagedItems.length} 项，悬浮状态栏可单项删除）`, 'success', 3800);
        } else {
          showToast(`已识别组件「${shortLabel}」(${sc.x}, ${sc.y})`, 'success');
        }
      }
    } catch (err) {
      showToast(`识别组件失败: ${String(err)}`, 'error');
    }
    return;
  }

  if (dist < 14) {
    renderAgentCursor({ id: 'u', kind: 'tap', x: end.x, y: end.y, method: 'user', ts: Date.now() });
    sendFastInput(
      { type: 'touch_tap', x: end.x, y: end.y },
      { kind: 'tap', x: end.x, y: end.y },
    );
    // Focus hidden IME proxy so user can immediately type Chinese/English or press Cmd+V/C on the phone screen
    elImeProxy.focus({ preventScroll: true });
  } else {
    const durSec = Math.max(0.12, Math.min(1.2, (Date.now() - start.ts) / 1000));
    renderAgentCursor({ id: 'u', kind: 'swipe', x: start.x, y: start.y, x2: end.x, y2: end.y, method: 'user', ts: Date.now() });
    sendFastInput(
      { type: 'touch_swipe', x1: start.x, y1: start.y, x2: end.x, y2: end.y, durationSec: durSec },
      { kind: 'swipe', x: start.x, y: start.y, x2: end.x, y2: end.y, durationSec: durSec },
    );
  }
});

// ---------------------------------------------------------------------------
// Drawer Tabs
// ---------------------------------------------------------------------------
const DRAWER_PAIRS: Array<[HTMLButtonElement, HTMLElement]> = [
  [elTabEnv, elDrawerEnv],
  [elTabLogs, elDrawerLogs],
  [elTabView, elDrawerView],
];

function toggleTab(tabBtn: HTMLButtonElement, drawerEl: HTMLElement) {
  const willOpen = drawerEl.classList.contains('hidden');
  for (const [btn, drw] of DRAWER_PAIRS) {
    drw.classList.add('hidden');
    btn.classList.remove('active');
    btn.setAttribute('aria-selected', 'false');
  }
  if (willOpen) {
    drawerEl.classList.remove('hidden');
    tabBtn.classList.add('active');
    tabBtn.setAttribute('aria-selected', 'true');
  }
}

elTabEnv.addEventListener('click', () => toggleTab(elTabEnv, elDrawerEnv));
elTabLogs.addEventListener('click', () => toggleTab(elTabLogs, elDrawerLogs));
elTabView.addEventListener('click', () => toggleTab(elTabView, elDrawerView));

// ---------------------------------------------------------------------------
// Header & Stage Controls
// ---------------------------------------------------------------------------
// Primary button = FULL shutdown of running simulators + stop all processes + clean cache!
elBtnStopClean.addEventListener('click', () => void performStopAndClean(true));
elOptShutdownClean.addEventListener('click', () => void performStopAndClean(true));
elOptStopCleanOnly.addEventListener('click', () => void performStopAndClean(false));

elBtnStopMenu.addEventListener('click', (e) => {
  e.stopPropagation();
  elStopMenu.classList.toggle('hidden');
});
document.addEventListener('click', (ev) => {
  elStopMenu.classList.add('hidden');
  if (!(ev.target as HTMLElement)?.closest('#staged-wrap')) {
    stagedPopoverPinned = false;
    setStagedPopoverOpen(false);
  }
});

elStagedWrap.addEventListener('mouseenter', () => {
  cancelStagedHoverClose();
  if (stagedItems.length > 0) setStagedPopoverOpen(true);
});
elStagedWrap.addEventListener('mouseleave', () => {
  scheduleStagedHoverClose();
});
elStagedBar.addEventListener('click', (ev) => {
  if ((ev.target as HTMLElement)?.closest('#btn-clear-staged')) return;
  ev.stopPropagation();
  stagedPopoverPinned = !stagedPopoverPinned;
  setStagedPopoverOpen(stagedPopoverPinned);
});
elStagedBar.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' || ev.key === ' ') {
    ev.preventDefault();
    stagedPopoverPinned = !stagedPopoverPinned;
    setStagedPopoverOpen(stagedPopoverPinned);
  } else if (ev.key === 'Escape') {
    stagedPopoverPinned = false;
    setStagedPopoverOpen(false);
  }
});
elBtnPopoverClear.addEventListener('click', (ev) => {
  ev.stopPropagation();
  void clearStagedContext(false);
});

async function startOrConnectSelectedDevice() {
  const myEpoch = ++uiStateEpoch;
  stoppingInProgress = false;
  lastStopMessage = null;
  const targetUdid = pendingSelectedUdid || elDeviceSelect.value || undefined;
  const chosen = [...allDevices.simulators, ...allDevices.physical].find((d) => d.udid === targetUdid);
  useMcpFrameFallback = false;
  receivedBinaryFrame = false;

  try {
    if (chosen && chosen.kind === 'simulator' && chosen.state !== 'Booted') {
      setIdleState('connecting', `正在启动 ${chosen.name}，首次启动约需 5~15 秒…`);
      await callToolChecked('ios_devices', { action: 'boot', udid: chosen.udid });
    } else if (!chosen) {
      setIdleState('connecting', '正在启动默认 iPhone 模拟器…');
      await callToolChecked('ios_devices', { action: 'boot' });
    } else {
      setIdleState('connecting', `正在连接 ${chosen.name}…`);
      await callToolChecked('ios_devices', { action: 'select', udid: chosen.udid });
    }
    if (myEpoch !== uiStateEpoch) return;
    const res = await callToolChecked('ios_app_resume', { udid: chosen?.udid });
    if (myEpoch !== uiStateEpoch) return;
    const sc = res.structuredContent as { status?: StreamStatus } | undefined;
    if (sc?.status) applyStatus(sc.status, true);
    await refreshStatus();
  } catch (err) {
    if (myEpoch === uiStateEpoch) {
      showToast(`启动或连接失败: ${String(err)}`, 'error');
      await refreshStatus();
    }
  }
}

elBtnResume.addEventListener('click', () => void startOrConnectSelectedDevice());
elBtnBootSim.addEventListener('click', () => void startOrConnectSelectedDevice());

elBtnRefresh.addEventListener('click', () => void refreshStatus(true));

elDeviceSelect.addEventListener('change', async () => {
  const udid = elDeviceSelect.value;
  if (!udid) return;
  const myEpoch = ++uiStateEpoch;
  pendingSelectedUdid = udid;
  const chosen = [...allDevices.simulators, ...allDevices.physical].find((d) => d.udid === udid);
  const isChosenRunning = chosen ? (chosen.state === 'Booted' || chosen.state === 'Connected') : false;

  // Never stealth-boot or auto-resume when panel was manually closed OR when selecting a shutdown simulator!
  if (currentStatus?.manuallyStopped || !isChosenRunning) {
    stopFallbackPolling();
    setIdleState(currentStatus?.manuallyStopped ? 'stopped' : 'no-device');
    if (chosen) {
      showToast(`已选中 ${chosen.name}（未自动启动，点击画面中的启动按钮才会运行）`, 'info', 3000);
    }
    return;
  }

  // Only hot-switch live stream when ALREADY actively streaming and switching to another running device
  try {
    receivedBinaryFrame = false;
    setIdleState('connecting', `正在切换到 ${chosen?.name ?? '目标设备'}…`);
    await callToolChecked('ios_devices', { action: 'select', udid });
    if (myEpoch !== uiStateEpoch) return;
    await callToolChecked('ios_app_resume', { udid });
    if (myEpoch !== uiStateEpoch) return;
    await refreshStatus();
  } catch (err) {
    if (myEpoch === uiStateEpoch) {
      showToast(`切换设备失败: ${String(err)}`, 'error');
    }
  }
});

// ---------------------------------------------------------------------------
// AI Collab & Hardware Buttons
// ---------------------------------------------------------------------------
elBtnPick.addEventListener('click', () => setPickMode(!pickMode));
elBtnPickCancel.addEventListener('click', (e) => {
  e.stopPropagation();
  setPickMode(false);
});

elBtnClearStaged.addEventListener('click', (ev) => {
  ev.stopPropagation();
  void clearStagedContext(false);
});

elBtnAttachShot.addEventListener('click', async () => {
  elBtnAttachShot.disabled = true;
  try {
    const res = await callToolChecked('ios_screenshot', { format: 'jpeg' });
    const sc = res.structuredContent as {
      resourceId?: string;
      resourceUri?: string;
      fileName?: string;
      filePath?: string;
      mimeType?: string;
      logicalWidth?: number;
      logicalHeight?: number;
    } | undefined;
    if (sc?.resourceUri) {
      const fileName = sc.fileName || sc.filePath?.split('/').pop() || `${sc.resourceId ?? 'ios'}.jpg`;
      const devName = currentStatus?.activeDevice?.name ?? 'iOS Simulator';
      const dim = sc.logicalWidth && sc.logicalHeight ? `${sc.logicalWidth}×${sc.logicalHeight}pt` : '';
      const attached = await appendStagedItem({
        kind: 'screenshot',
        displayTitle: fileName,
        metaText: dim ? `${devName} · ${dim}` : devName,
        thumbDataUrl: captureLiveThumbDataUrl(),
        block: {
          type: 'resource_link',
          uri: sc.resourceUri,
          name: fileName,
          title: fileName,
          description: `iOS screenshot (${devName}, ${sc.logicalWidth}x${sc.logicalHeight}pt) -> ${sc.filePath ?? ''}`,
          mimeType: sc.mimeType ?? 'image/jpeg',
        },
      });
      if (attached) {
        showToast(`已附带「${fileName}」（当前共 ${stagedItems.length} 项，悬浮状态栏可单项删除）`, 'success', 3800);
      } else {
        showToast(`已保存截屏到缓存: ${fileName}`, 'success');
      }
    }
    await refreshStatus();
  } catch (err) {
    showToast(`截屏失败: ${String(err)}`, 'error');
  } finally {
    elBtnAttachShot.disabled = !elIdleOverlay.classList.contains('hidden');
  }
});

elBtnHome.addEventListener('click', () => {
  sendFastInput({ type: 'button', button: 'home' }, { kind: 'button', button: 'home' });
});
elBtnLock.addEventListener('click', () => {
  sendFastInput({ type: 'button', button: 'lock' }, { kind: 'button', button: 'lock' });
});
elBtnRotate.addEventListener('click', () => void doRotate('right'));
elBtnRotateLeft.addEventListener('click', () => void doRotate('left'));
elBtnRotateRight.addEventListener('click', () => void doRotate('right'));
elBtnShake.addEventListener('click', async () => {
  elBtnShake.disabled = true;
  try {
    await callToolChecked('ios_app_touch', { kind: 'shake' });
    showToast('已触发摇一摇手势', 'success', 2000);
  } catch (err) {
    showToast(`摇一摇失败: ${String(err)}`, 'error');
  } finally {
    elBtnShake.disabled = !elIdleOverlay.classList.contains('hidden');
  }
});

// ---------------------------------------------------------------------------
// Direct Screen Keyboard / Chinese IME Proxy & Cmd+V / Cmd+C
// ---------------------------------------------------------------------------
let imeComposing = false;
let asciiBuffer = '';
let asciiFlushTimer: number | null = null;
let pasteHandledAt = 0;

function flushAsciiBuffer() {
  if (asciiFlushTimer !== null) {
    window.clearTimeout(asciiFlushTimer);
    asciiFlushTimer = null;
  }
  const pending = asciiBuffer;
  asciiBuffer = '';
  if (!pending) return;
  sendFastInput({ type: 'type', text: pending }, { kind: 'type', text: pending });
}

elImeProxy.addEventListener('blur', () => {
  flushAsciiBuffer();
});

elImeProxy.addEventListener('compositionstart', () => {
  imeComposing = true;
  flushAsciiBuffer();
});

elImeProxy.addEventListener('compositionend', (ev) => {
  imeComposing = false;
  const committed = (ev.data || elImeProxy.value || '').trim();
  elImeProxy.value = '';
  if (!committed) return;
  showToast(`正在输入「${committed.slice(0, 16)}」…`, 'info', 1400);
  void callToolChecked('ios_app_touch', { kind: 'type', text: committed }).catch((err) => {
    showToast(`中文输入失败: ${String(err)}`, 'error');
  });
});

elImeProxy.addEventListener('input', () => {
  if (imeComposing) return;
  const val = elImeProxy.value;
  elImeProxy.value = '';
  if (!val) return;
  // Non-ASCII direct input (e.g. macOS emoji picker or direct CJK paste) goes immediately
  if (!/^[\x20-\x7E]+$/.test(val)) {
    flushAsciiBuffer();
    void callToolChecked('ios_app_touch', { kind: 'type', text: val }).catch((err) => {
      showToast(`输入失败: ${String(err)}`, 'error');
    });
    return;
  }
  asciiBuffer += val;
  if (asciiFlushTimer !== null) window.clearTimeout(asciiFlushTimer);
  asciiFlushTimer = window.setTimeout(flushAsciiBuffer, 110);
});

elImeProxy.addEventListener('paste', (ev) => {
  ev.preventDefault();
  pasteHandledAt = Date.now();
  flushAsciiBuffer();
  const pasted = ev.clipboardData?.getData('text/plain');
  elImeProxy.value = '';
  showToast('正在粘贴到模拟器…', 'info', 1400);
  void callToolChecked(
    'ios_app_touch',
    pasted !== undefined && pasted.length > 0 ? { kind: 'paste', text: pasted } : { kind: 'paste' },
  )
    .then(() => showToast('已粘贴到模拟器输入框', 'success', 1800))
    .catch((err) => showToast(`粘贴失败: ${String(err)}`, 'error'));
});

elImeProxy.addEventListener('keydown', (ev) => {
  if (imeComposing) return;

  if (ev.key === 'Escape') {
    elImeProxy.blur();
    return;
  }

  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'c') {
    ev.preventDefault();
    void callToolChecked('ios_app_touch', { kind: 'copy_to_mac' })
      .then((res) => {
        const sc = res.structuredContent as { text?: string } | undefined;
        showToast(`已复制模拟器内容到 Mac 剪贴板（${sc?.text?.length ?? 0} 字符）`, 'success', 2400);
      })
      .catch((err) => showToast(`复制失败: ${String(err)}`, 'error'));
    return;
  }

  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'v') {
    // Wait a tick for native `paste` event; if sandbox suppresses `paste`, read Mac pbpaste via backend
    window.setTimeout(() => {
      if (Date.now() - pasteHandledAt < 180) return;
      flushAsciiBuffer();
      void callToolChecked('ios_app_touch', { kind: 'paste' })
        .then(() => showToast('已将 Mac 剪贴板粘贴到模拟器', 'success', 1800))
        .catch((err) => showToast(`粘贴失败: ${String(err)}`, 'error'));
    }, 60);
    return;
  }

  if (ev.key === 'Enter') {
    ev.preventDefault();
    flushAsciiBuffer();
    sendFastInput({ type: 'button', button: 'enter' }, { kind: 'button', button: 'enter' });
  } else if (ev.key === 'Backspace') {
    ev.preventDefault();
    flushAsciiBuffer();
    sendFastInput({ type: 'button', button: 'delete' }, { kind: 'button', button: 'delete' });
  }
});

// ---------------------------------------------------------------------------
// Auto-Sync Clipboard Toggle (Optimistic + Rollback)
// ---------------------------------------------------------------------------
async function setAutoSyncOptimistic(enabled: boolean) {
  const prev = elBtnAutosyncOn.classList.contains('active');
  elBtnAutosyncOn.classList.toggle('active', enabled);
  elBtnAutosyncOff.classList.toggle('active', !enabled);
  try {
    await callToolChecked('ios_app_touch', { kind: 'clipboard_auto_sync', enabled });
    showToast(enabled ? '已开启 Mac 与模拟器剪贴板自动双向同步' : '已关闭剪贴板自动同步', enabled ? 'success' : 'info', 2200);
  } catch (err) {
    elBtnAutosyncOn.classList.toggle('active', prev);
    elBtnAutosyncOff.classList.toggle('active', !prev);
    showToast(`设置失败: ${String(err)}`, 'error');
  }
}
elBtnAutosyncOn.addEventListener('click', () => void setAutoSyncOptimistic(true));
elBtnAutosyncOff.addEventListener('click', () => void setAutoSyncOptimistic(false));

// ---------------------------------------------------------------------------
// Drawer 2: Appearance & Environment (Optimistic + Checked Error Handling)
// ---------------------------------------------------------------------------
async function setAppearanceOptimistic(mode: 'light' | 'dark') {
  const prevDark = elBtnAppearanceDark.classList.contains('active');
  elBtnAppearanceDark.classList.toggle('active', mode === 'dark');
  elBtnAppearanceLight.classList.toggle('active', mode === 'light');
  try {
    await callToolChecked('ios_env', { appearance: mode });
    showToast(mode === 'dark' ? '已切换为深色外观' : '已切换为浅色外观', 'success', 1800);
  } catch (err) {
    elBtnAppearanceDark.classList.toggle('active', prevDark);
    elBtnAppearanceLight.classList.toggle('active', !prevDark);
    showToast(`切换失败: ${String(err)}`, 'error');
  }
}
elBtnAppearanceLight.addEventListener('click', () => void setAppearanceOptimistic('light'));
elBtnAppearanceDark.addEventListener('click', () => void setAppearanceOptimistic('dark'));

async function setStatusBarOptimistic(mode: 'clean' | 'clear') {
  const prevClean = elBtnSbClean.classList.contains('active');
  elBtnSbClean.classList.toggle('active', mode === 'clean');
  elBtnSbClear.classList.toggle('active', mode === 'clear');
  try {
    await callToolChecked('ios_env', { statusBar: mode });
    showToast(mode === 'clean' ? '已开启 9:41 满电干净状态栏' : '已恢复默认状态栏', 'success', 1800);
  } catch (err) {
    elBtnSbClean.classList.toggle('active', prevClean);
    elBtnSbClear.classList.toggle('active', !prevClean);
    showToast(`状态栏设置失败: ${String(err)}`, 'error');
  }
}
elBtnSbClean.addEventListener('click', () => void setStatusBarOptimistic('clean'));
elBtnSbClear.addEventListener('click', () => void setStatusBarOptimistic('clear'));

elBtnApplyFont.addEventListener('click', async () => {
  elBtnApplyFont.disabled = true;
  try {
    await callToolChecked('ios_env', { contentSize: elSelectFontSize.value });
    showToast('已应用新的系统字号', 'success', 2000);
  } catch (err) {
    showToast(`设置字号失败: ${String(err)}`, 'error');
  } finally {
    elBtnApplyFont.disabled = !elIdleOverlay.classList.contains('hidden');
  }
});

elBtnOpenUrl.addEventListener('click', async () => {
  const url = elInputDeeplink.value.trim();
  if (!url) return;
  elBtnOpenUrl.disabled = true;
  try {
    await callToolChecked('ios_env', { openUrl: url });
    showToast(`已在模拟器中打开: ${url}`, 'success');
  } catch (err) {
    showToast(`打开失败: ${String(err)}`, 'error');
  } finally {
    elBtnOpenUrl.disabled = !elIdleOverlay.classList.contains('hidden');
  }
});

elBtnSendPush.addEventListener('click', async () => {
  const bundleId = elInputPushBundle.value.trim();
  const body = elInputPushBody.value.trim() || '来自 AGY iOS 的测试推送';
  if (!bundleId) {
    showToast('请先填写目标 App 的 Bundle ID', 'error');
    return;
  }
  elBtnSendPush.disabled = true;
  try {
    await callToolChecked('ios_env', { push: { bundleId, title: 'AGY iOS', body } });
    showToast(`已向 ${bundleId} 发送模拟推送`, 'success');
  } catch (err) {
    showToast(`推送失败: ${String(err)}`, 'error');
  } finally {
    elBtnSendPush.disabled = !elIdleOverlay.classList.contains('hidden');
  }
});

// ---------------------------------------------------------------------------
// Drawer 3: Logs (Optimistic Toggle)
// ---------------------------------------------------------------------------
elBtnLogStream.addEventListener('click', () => {
  const enable = !currentStatus?.logsStreaming;
  if (ws && ws.readyState === WebSocket.OPEN) {
    elBtnLogStream.textContent = enable ? '停止监听' : '开始监听';
    if (currentStatus) currentStatus = { ...currentStatus, logsStreaming: enable };
    ws.send(JSON.stringify({ type: 'toggle_logs', enable, process: elInputLogProcess.value.trim() }));
  } else {
    showToast('实时日志需要先启动并连接模拟器', 'error');
  }
});
elBtnLogClear.addEventListener('click', () => {
  logBuffer = [];
  renderLogs();
});
elInputLogFilter.addEventListener('input', () => renderLogs());

// ---------------------------------------------------------------------------
// Drawer 4: View Settings & USB WDA
// ---------------------------------------------------------------------------
elSizeFit.addEventListener('click', () => {
  sizeMode = 'fit';
  applyViewportSizing();
});
elSizeS.addEventListener('click', () => {
  sizeMode = 's';
  applyViewportSizing();
});
elSizeM.addEventListener('click', () => {
  sizeMode = 'm';
  applyViewportSizing();
});
elSizeL.addEventListener('click', () => {
  sizeMode = 'l';
  applyViewportSizing();
});
elBtnZoomOut.addEventListener('click', () => {
  sizeMode = 'zoom';
  zoomPct = Math.max(50, zoomPct - 10);
  applyViewportSizing();
});
elBtnZoomIn.addEventListener('click', () => {
  sizeMode = 'zoom';
  zoomPct = Math.min(125, zoomPct + 10);
  applyViewportSizing();
});

elTrailAi.addEventListener('click', () => applyTrailMode('ai'));
elTrailAll.addEventListener('click', () => applyTrailMode('all'));
elTrailOff.addEventListener('click', () => applyTrailMode('off'));

elFrameShell.addEventListener('click', () => applyFrameStyle('shell'));
elFrameBezel.addEventListener('click', () => applyFrameStyle('bezel'));
elFrameNone.addEventListener('click', () => applyFrameStyle('none'));

elBtnWdaConnect.addEventListener('click', async () => {
  elBtnWdaConnect.disabled = true;
  showToast('正在通过 iproxy 连接 USB 真机 WebDriverAgent…', 'info');
  try {
    const res = await callToolChecked('ios_wda', { action: 'connect' });
    const txt = res.content?.find((c) => c.type === 'text') as { text?: string } | undefined;
    showToast(txt?.text || 'WDA 状态已更新', 'success', 4500);
    await refreshStatus();
  } catch (err) {
    showToast(`WDA 连接失败: ${String(err)}`, 'error', 5500);
  } finally {
    elBtnWdaConnect.disabled = false;
  }
});
elBtnWdaDisconnect.addEventListener('click', async () => {
  elBtnWdaDisconnect.disabled = true;
  try {
    await callToolChecked('ios_wda', { action: 'disconnect' });
    showToast('已断开 USB 真机隧道', 'info');
    await refreshStatus();
  } catch (err) {
    showToast(`断开失败: ${String(err)}`, 'error');
  } finally {
    elBtnWdaDisconnect.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// MCP App SDK Lifecycle (guard against stale host replay after user Stop/Switch!)
// ---------------------------------------------------------------------------
app.ontoolresult = (result) => {
  if (stoppingInProgress || hasHydratedFromServer) return;
  const sc = result.structuredContent as {
    status?: StreamStatus;
    devices?: { simulators: DeviceInfo[]; physical: DeviceInfo[]; activeUdid: string | null };
  } | undefined;
  if (sc?.devices) applyDevices(sc.devices);
  if (sc?.status) applyStatus(sc.status, true);
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function bootstrap() {
  syncLiveControls(false);
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    const caps = app.getHostCapabilities();
    if (!caps?.updateModelContext) {
      elBtnPick.classList.add('hidden');
      const aiRow = elBtnAttachShot.parentElement;
      if (aiRow) aiRow.classList.add('single-col');
      const span = elBtnAttachShot.querySelector('span');
      if (span) span.textContent = '保存截屏到缓存';
    }

    applyFrameStyle(frameStyle);
    await refreshStatus();
    statusPollTimer = window.setInterval(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        void refreshStatus();
      }
    }, 8000);
  } catch (err) {
    showToast(`侧边栏初始化失败: ${String(err)}`, 'error');
  }
}

void bootstrap();
void statusPollTimer;
