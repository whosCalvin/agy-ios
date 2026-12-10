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
  manuallyStopped: boolean;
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
const elPhoneFrame = $<HTMLDivElement>('phone-frame');
const elScreenBox = $<HTMLDivElement>('screen-box');
const elLiveImg = $<HTMLImageElement>('live-img');
const elCursorLayer = document.getElementById('cursor-layer') as unknown as SVGSVGElement;
const elPickBanner = $<HTMLDivElement>('pick-banner');
const elIdleOverlay = $<HTMLDivElement>('idle-overlay');
const elIdleIcon = $<HTMLDivElement>('idle-icon');
const elIdleTitle = $<HTMLDivElement>('idle-title');
const elIdleSub = $<HTMLDivElement>('idle-sub');
const elBtnResume = $<HTMLButtonElement>('btn-resume');
const elBtnBootSim = $<HTMLButtonElement>('btn-boot-sim');

const elBtnHome = $<HTMLButtonElement>('btn-home');
const elBtnPick = $<HTMLButtonElement>('btn-pick');
const elBtnAttachShot = $<HTMLButtonElement>('btn-attach-shot');
const elBtnThemeToggle = $<HTMLButtonElement>('btn-theme-toggle');
const elBtnStatusbar = $<HTMLButtonElement>('btn-statusbar');
const elBtnToggleType = $<HTMLButtonElement>('btn-toggle-type');
const elBtnToggleDebug = $<HTMLButtonElement>('btn-toggle-debug');
const elBtnToggleLogs = $<HTMLButtonElement>('btn-toggle-logs');

const elDrawerType = $<HTMLElement>('drawer-type');
const elDrawerDebug = $<HTMLElement>('drawer-debug');
const elDrawerLogs = $<HTMLElement>('drawer-logs');

const elInputText = $<HTMLInputElement>('input-text');
const elBtnSendText = $<HTMLButtonElement>('btn-send-text');
const elBtnKeyEnter = $<HTMLButtonElement>('btn-key-enter');
const elBtnKeyDel = $<HTMLButtonElement>('btn-key-del');

const elInputDeeplink = $<HTMLInputElement>('input-deeplink');
const elBtnOpenUrl = $<HTMLButtonElement>('btn-open-url');
const elSelectFontSize = $<HTMLSelectElement>('select-font-size');
const elBtnApplyFont = $<HTMLButtonElement>('btn-apply-font');
const elInputPushBundle = $<HTMLInputElement>('input-push-bundle');
const elInputPushBody = $<HTMLInputElement>('input-push-body');
const elBtnSendPush = $<HTMLButtonElement>('btn-send-push');
const elWdaStatusText = $<HTMLSpanElement>('wda-status-text');
const elBtnWdaConnect = $<HTMLButtonElement>('btn-wda-connect');
const elBtnWdaDisconnect = $<HTMLButtonElement>('btn-wda-disconnect');

const elInputLogProcess = $<HTMLInputElement>('input-log-process');
const elInputLogFilter = $<HTMLInputElement>('input-log-filter');
const elBtnLogStream = $<HTMLButtonElement>('btn-log-stream');
const elBtnLogClear = $<HTMLButtonElement>('btn-log-clear');
const elLogOutput = $<HTMLPreElement>('log-output');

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
let fallbackPollTimer: number | null = null;
let statusPollTimer: number | null = null;
let useMcpFrameFallback = false;
let pickMode = false;
let darkModeNext: 'dark' | 'light' = 'dark';
let statusBarCleanNext = true;
let toastTimer: number | null = null;
let logBuffer: string[] = [];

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

function setIdleState(mode: 'stopped' | 'no-device' | 'connecting' | 'live', detail?: string) {
  if (mode === 'live') {
    elIdleOverlay.classList.add('hidden');
    elLiveImg.classList.remove('hidden');
    return;
  }

  elIdleOverlay.classList.remove('hidden');
  elLiveImg.classList.add('hidden');
  elLiveImg.removeAttribute('src');

  if (mode === 'stopped') {
    elIdleIcon.textContent = '🧹';
    elIdleTitle.textContent = '已停止后台服务并清理缓存';
    elIdleSub.textContent = detail || '所有推流、日志和隧道进程已退出，缓存已清空。需要时点击下方重新连接。';
    elBtnResume.classList.remove('hidden');
    elBtnBootSim.classList.add('hidden');
  } else if (mode === 'no-device') {
    elIdleIcon.textContent = '📱';
    elIdleTitle.textContent = '未检测到已启动的 iOS 模拟器';
    elIdleSub.textContent = detail || '点击下方一键启动默认 iPhone 模拟器，或在顶部下拉框选择设备。';
    elBtnResume.classList.add('hidden');
    elBtnBootSim.classList.remove('hidden');
  } else {
    elIdleIcon.textContent = '⏳';
    elIdleTitle.textContent = '正在建立实时画面流…';
    elIdleSub.textContent = detail || '连接到本机 iOS Simulator';
    elBtnResume.classList.remove('hidden');
    elBtnBootSim.classList.add('hidden');
  }
}

function stopFallbackPolling() {
  if (fallbackPollTimer !== null) {
    window.clearInterval(fallbackPollTimer);
    fallbackPollTimer = null;
  }
}

function startFallbackPolling() {
  stopFallbackPolling();
  useMcpFrameFallback = true;
  let busy = false;
  const tick = async () => {
    if (busy || currentStatus?.manuallyStopped) return;
    busy = true;
    try {
      const res = await app.callServerTool({ name: 'ios_app_frame', arguments: {} });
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

  // Update phone aspect ratio & SVG viewBox to exact device logical dimensions
  const lw = status.activeDevice.logicalWidth || 393;
  const lh = status.activeDevice.logicalHeight || 852;
  elPhoneFrame.style.aspectRatio = `${lw} / ${lh}`;
  elCursorLayer.setAttribute('viewBox', `0 0 ${lw} ${lh}`);

  // Connect WebSocket for live Agent Cursor + log stream + instant status updates
  if (status.wsOrigin && (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING)) {
    try {
      ws = new WebSocket(`${status.wsOrigin}/ws`);
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type: string; data: unknown };
          if (msg.type === 'status') {
            applyStatus(msg.data as StreamStatus, false);
          } else if (msg.type === 'agent_action') {
            renderAgentCursor(msg.data as AgentActionEvent);
          } else if (msg.type === 'log_line') {
            appendLogLine((msg.data as { line: string }).line);
          } else if (msg.type === 'stop_clean_result') {
            const res = msg.data as StopCleanResult;
            showToast(`✅ ${res.message}`, 'success', 5500);
          }
        } catch {
          // ignore
        }
      };
    } catch {
      ws = null;
    }
  }

  if (useMcpFrameFallback) {
    startFallbackPolling();
    return;
  }

  // Prefer direct 20fps MJPEG stream from loopback
  if (status.streamUrl) {
    const cacheBustUrl = `${status.streamUrl}?t=${Date.now()}`;
    if (!elLiveImg.src || !elLiveImg.src.startsWith(status.streamUrl)) {
      elLiveImg.onload = () => {
        setIdleState('live');
      };
      elLiveImg.onerror = () => {
        if (!currentStatus?.manuallyStopped) {
          startFallbackPolling();
        }
      };
      elLiveImg.src = cacheBustUrl;
    }
  } else {
    startFallbackPolling();
  }
}

function applyDevices(devices: { simulators: DeviceInfo[]; physical: DeviceInfo[]; activeUdid: string | null }) {
  allDevices = devices;
  elDeviceSelect.innerHTML = '';

  const booted = devices.simulators.filter((s) => s.state === 'Booted');
  const others = devices.simulators.filter((s) => s.state !== 'Booted');

  const addGroup = (label: string, items: DeviceInfo[]) => {
    if (items.length === 0) return;
    const grp = document.createElement('optgroup');
    grp.label = label;
    for (const d of items) {
      const opt = document.createElement('option');
      opt.value = d.udid;
      opt.textContent = `${d.state === 'Booted' || d.state === 'Connected' ? '● ' : '○ '}${d.name} (${d.runtime})`;
      if (d.udid === devices.activeUdid) opt.selected = true;
      grp.appendChild(opt);
    }
    elDeviceSelect.appendChild(grp);
  };

  addGroup('已启动模拟器', booted);
  addGroup('USB 真机', devices.physical);
  addGroup('其他可用模拟器', others.slice(0, 12));

  if (elDeviceSelect.options.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '无可用 iOS 设备';
    elDeviceSelect.appendChild(opt);
  }
}

function applyStatus(status: StreamStatus, triggerStream = true) {
  currentStatus = status;

  elStatusDot.className = `status-dot ${status.state}`;
  elFooterDevice.textContent = status.activeDevice
    ? `${status.activeDevice.name} · ${status.activeDevice.logicalWidth}×${status.activeDevice.logicalHeight}pt`
    : '未连接设备';

  const procCount = status.activeProcesses.length;
  elFooterStats.textContent = `缓存 ${fmtBytes(status.cache.totalBytes)} (${status.cache.fileCount}) · ${procCount} 进程`;
  elDropdownCacheMeta.textContent = `当前缓存：${fmtBytes(status.cache.totalBytes)} (${status.cache.fileCount} 文件) · 活跃进程：${procCount}`;

  // WDA controls
  if (status.wda.connected) {
    elWdaStatusText.textContent = `已连接 ${status.wda.deviceName ?? status.wda.udid} (:${status.wda.wdaPort})`;
    elBtnWdaConnect.classList.add('hidden');
    elBtnWdaDisconnect.classList.remove('hidden');
  } else {
    elWdaStatusText.textContent = status.wda.error ? `未连接 (${status.wda.error.slice(0, 48)})` : '未连接 USB 真机';
    elBtnWdaConnect.classList.remove('hidden');
    elBtnWdaDisconnect.classList.add('hidden');
  }

  // Log button label
  elBtnLogStream.textContent = status.logsStreaming ? '停止日志' : '开始日志';
  elBtnToggleLogs.classList.toggle('active', status.logsStreaming || !elDrawerLogs.classList.contains('hidden'));

  if (status.manuallyStopped) {
    stopFallbackPolling();
    setIdleState('stopped');
  } else if (triggerStream) {
    connectStream(status);
  }
}

function renderAgentCursor(ev: AgentActionEvent) {
  const ns = 'http://www.w3.org/2000/svg';
  const g = document.createElementNS(ns, 'g');
  const isUser = ev.method === 'user';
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

function appendLogLine(line: string) {
  logBuffer.push(line);
  if (logBuffer.length > 300) {
    logBuffer = logBuffer.slice(-300);
  }
  renderLogs();
}

function renderLogs() {
  const filter = elInputLogFilter.value.trim().toLowerCase();
  const visible = filter ? logBuffer.filter((l) => l.toLowerCase().includes(filter)) : logBuffer;
  elLogOutput.textContent = visible.length > 0 ? visible.join('\n') : '(无匹配日志)';
  elLogOutput.scrollTop = elLogOutput.scrollHeight;
}

async function refreshStatus() {
  try {
    const res = await app.callServerTool({ name: 'ios_app_status', arguments: {} });
    const sc = res.structuredContent as {
      status?: StreamStatus;
      devices?: { simulators: DeviceInfo[]; physical: DeviceInfo[]; activeUdid: string | null };
    } | undefined;
    if (sc?.devices) applyDevices(sc.devices);
    if (sc?.status) applyStatus(sc.status, true);
  } catch (err) {
    showToast(`刷新失败: ${String(err)}`, 'error');
  }
}

async function performStopAndClean(shutdownSimulator: boolean) {
  elStopMenu.classList.add('hidden');
  elBtnStopClean.disabled = true;
  try {
    stopFallbackPolling();
    const res = await app.callServerTool({
      name: 'ios_stop_and_clean',
      arguments: { shutdownSimulator },
    });
    const sc = res.structuredContent as StopCleanResult | undefined;
    const msg = sc?.message || '已停止推流并清理缓存';
    showToast(`✅ ${msg}`, 'success', 6000);
    setIdleState('stopped', msg);
    await refreshStatus();
  } catch (err) {
    showToast(`清理失败: ${String(err)}`, 'error');
  } finally {
    elBtnStopClean.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Direct Touch & Pick Element on Phone Screen
// ---------------------------------------------------------------------------
let pointerDownPos: { x: number; y: number; ts: number } | null = null;

function toLogicalCoords(ev: PointerEvent): { x: number; y: number } {
  const rect = elScreenBox.getBoundingClientRect();
  const lw = currentStatus?.activeDevice?.logicalWidth || 393;
  const lh = currentStatus?.activeDevice?.logicalHeight || 852;
  const normX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  const normY = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
  return {
    x: Math.round(normX * lw * 10) / 10,
    y: Math.round(normY * lh * 10) / 10,
  };
}

elScreenBox.addEventListener('pointerdown', (ev) => {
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
    pickMode = false;
    elBtnPick.classList.remove('active');
    elScreenBox.classList.remove('pick-mode');
    elPickBanner.classList.add('hidden');
    showToast('正在识别元素并附带到对话…', 'info', 2500);
    try {
      const res = await app.callServerTool({
        name: 'ios_app_pick_element',
        arguments: { x: end.x, y: end.y },
      });
      const sc = res.structuredContent as {
        x: number;
        y: number;
        node?: { ref: string; type: string; label?: string; identifier?: string; x: number; y: number; width: number; height: number } | null;
        ocrHit?: { text: string } | null;
        screenshotPath: string;
        device: DeviceInfo;
      } | undefined;
      if (sc) {
        const label = sc.node?.label || sc.node?.identifier || sc.ocrHit?.text || `(${sc.x}, ${sc.y})`;
        const summary = [
          `[iOS Simulator Picked Element]`,
          `Device: ${sc.device.name} (${sc.device.runtime}, ${sc.device.logicalWidth}x${sc.device.logicalHeight}pt)`,
          `Tap Point: (${sc.x}, ${sc.y})`,
          sc.node
            ? `Accessibility Node: ${sc.node.ref} ${sc.node.type} label=${JSON.stringify(sc.node.label ?? '')} id=${JSON.stringify(sc.node.identifier ?? '')} frame=[${sc.node.x},${sc.node.y},${sc.node.width}x${sc.node.height}]`
            : sc.ocrHit
              ? `Vision OCR Text: "${sc.ocrHit.text}"`
              : `No accessibility node at point (coordinates only)`,
          `Screenshot Path: ${sc.screenshotPath}`,
        ].join('\n');

        const caps = app.getHostCapabilities();
        if (caps?.updateModelContext) {
          await app.updateModelContext({
            content: [
              {
                type: 'text',
                text: summary,
                _meta: { 'com.google.antigravity/ui': { label: `📱 ${label}` } },
              },
            ],
          });
          showToast(`📎 已附带元素「${label}」与截图路径到下一条对话`, 'success');
        } else {
          showToast(`识别到「${label}」(${sc.x}, ${sc.y})`, 'success');
        }
      }
    } catch (err) {
      showToast(`拾取失败: ${String(err)}`, 'error');
    }
    return;
  }

  // Normal interactive tap or swipe
  if (dist < 14) {
    renderAgentCursor({ id: 'u', kind: 'tap', x: end.x, y: end.y, method: 'user', ts: Date.now() });
    await app.callServerTool({ name: 'ios_app_touch', arguments: { kind: 'tap', x: end.x, y: end.y } }).catch(() => undefined);
  } else {
    const durSec = Math.max(0.15, Math.min(1.5, (Date.now() - start.ts) / 1000));
    renderAgentCursor({ id: 'u', kind: 'swipe', x: start.x, y: start.y, x2: end.x, y2: end.y, method: 'user', ts: Date.now() });
    await app
      .callServerTool({
        name: 'ios_app_touch',
        arguments: { kind: 'swipe', x: start.x, y: start.y, x2: end.x, y2: end.y, durationSec: durSec },
      })
      .catch(() => undefined);
  }
});

// ---------------------------------------------------------------------------
// Button Wiring
// ---------------------------------------------------------------------------
elBtnStopClean.addEventListener('click', () => void performStopAndClean(false));
elOptStopCleanOnly.addEventListener('click', () => void performStopAndClean(false));
elOptShutdownClean.addEventListener('click', () => void performStopAndClean(true));

elBtnStopMenu.addEventListener('click', (e) => {
  e.stopPropagation();
  elStopMenu.classList.toggle('hidden');
});
document.addEventListener('click', () => {
  elStopMenu.classList.add('hidden');
});

elBtnResume.addEventListener('click', async () => {
  useMcpFrameFallback = false;
  setIdleState('connecting');
  try {
    const res = await app.callServerTool({ name: 'ios_app_resume', arguments: {} });
    const sc = res.structuredContent as { status?: StreamStatus } | undefined;
    if (sc?.status) applyStatus(sc.status, true);
    else await refreshStatus();
  } catch (err) {
    showToast(`重新连接失败: ${String(err)}`, 'error');
  }
});

elBtnBootSim.addEventListener('click', async () => {
  setIdleState('connecting', '正在启动 iOS 模拟器，首次启动可能需要 10~20 秒…');
  try {
    await app.callServerTool({ name: 'ios_devices', arguments: { action: 'boot' } });
    await app.callServerTool({ name: 'ios_app_resume', arguments: {} });
    await refreshStatus();
  } catch (err) {
    showToast(`启动模拟器失败: ${String(err)}`, 'error');
    setIdleState('no-device');
  }
});

elBtnRefresh.addEventListener('click', () => void refreshStatus());

elDeviceSelect.addEventListener('change', async () => {
  const udid = elDeviceSelect.value;
  if (!udid) return;
  const chosen = [...allDevices.simulators, ...allDevices.physical].find((d) => d.udid === udid);
  try {
    if (chosen && chosen.kind === 'simulator' && chosen.state !== 'Booted') {
      setIdleState('connecting', `正在启动 ${chosen.name}…`);
      await app.callServerTool({ name: 'ios_devices', arguments: { action: 'boot', udid } });
    } else {
      await app.callServerTool({ name: 'ios_devices', arguments: { action: 'select', udid } });
    }
    await app.callServerTool({ name: 'ios_app_resume', arguments: { udid } });
    await refreshStatus();
  } catch (err) {
    showToast(`切换设备失败: ${String(err)}`, 'error');
  }
});

elBtnHome.addEventListener('click', () => {
  void app.callServerTool({ name: 'ios_app_touch', arguments: { kind: 'button', button: 'home' } });
});

elBtnPick.addEventListener('click', () => {
  pickMode = !pickMode;
  elBtnPick.classList.toggle('active', pickMode);
  elScreenBox.classList.toggle('pick-mode', pickMode);
  elPickBanner.classList.toggle('hidden', !pickMode);
});

elBtnAttachShot.addEventListener('click', async () => {
  try {
    const res = await app.callServerTool({ name: 'ios_screenshot', arguments: { format: 'jpeg' } });
    const txt = res.content?.find((c) => c.type === 'text') as { text?: string } | undefined;
    const caps = app.getHostCapabilities();
    if (caps?.updateModelContext && txt?.text) {
      await app.updateModelContext({
        content: [
          {
            type: 'text',
            text: `[iOS Simulator Screenshot]\n${txt.text}`,
            _meta: { 'com.google.antigravity/ui': { label: '📸 iOS 截屏' } },
          },
        ],
      });
      showToast('📎 已将当前模拟器截屏路径附带到下一条对话', 'success');
    } else {
      showToast(txt?.text || '已保存截屏到缓存', 'success');
    }
    await refreshStatus();
  } catch (err) {
    showToast(`截屏失败: ${String(err)}`, 'error');
  }
});

elBtnThemeToggle.addEventListener('click', async () => {
  const mode = darkModeNext;
  darkModeNext = mode === 'dark' ? 'light' : 'dark';
  try {
    await app.callServerTool({ name: 'ios_env', arguments: { appearance: mode } });
    showToast(`已切换模拟器为 ${mode === 'dark' ? '深色模式' : '浅色模式'}`, 'success', 2000);
  } catch (err) {
    showToast(`切换外观失败: ${String(err)}`, 'error');
  }
});

elBtnStatusbar.addEventListener('click', async () => {
  const mode = statusBarCleanNext ? 'clean' : 'clear';
  statusBarCleanNext = !statusBarCleanNext;
  try {
    await app.callServerTool({ name: 'ios_env', arguments: { statusBar: mode } });
    showToast(mode === 'clean' ? '已设为 9:41 满电状态栏' : '已恢复默认状态栏', 'success', 2000);
  } catch (err) {
    showToast(`状态栏设置失败: ${String(err)}`, 'error');
  }
});

function toggleDrawer(target: HTMLElement, btn: HTMLButtonElement) {
  const willOpen = target.classList.contains('hidden');
  [elDrawerType, elDrawerDebug, elDrawerLogs].forEach((d) => d.classList.add('hidden'));
  [elBtnToggleType, elBtnToggleDebug, elBtnToggleLogs].forEach((b) => b.classList.remove('active'));
  if (willOpen) {
    target.classList.remove('hidden');
    btn.classList.add('active');
  }
}

elBtnToggleType.addEventListener('click', () => {
  toggleDrawer(elDrawerType, elBtnToggleType);
  if (!elDrawerType.classList.contains('hidden')) elInputText.focus();
});
elBtnToggleDebug.addEventListener('click', () => toggleDrawer(elDrawerDebug, elBtnToggleDebug));
elBtnToggleLogs.addEventListener('click', () => toggleDrawer(elDrawerLogs, elBtnToggleLogs));

async function sendTextInput() {
  const text = elInputText.value;
  if (!text) return;
  elInputText.value = '';
  try {
    await app.callServerTool({ name: 'ios_app_touch', arguments: { kind: 'type', text } });
  } catch (err) {
    showToast(`输入失败: ${String(err)}`, 'error');
  }
}
elBtnSendText.addEventListener('click', () => void sendTextInput());
elInputText.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') void sendTextInput();
});
elBtnKeyEnter.addEventListener('click', () => {
  void app.callServerTool({ name: 'ios_app_touch', arguments: { kind: 'button', button: 'enter' } });
});
elBtnKeyDel.addEventListener('click', () => {
  void app.callServerTool({ name: 'ios_app_touch', arguments: { kind: 'button', button: 'delete' } });
});

elBtnOpenUrl.addEventListener('click', async () => {
  const url = elInputDeeplink.value.trim();
  if (!url) return;
  try {
    await app.callServerTool({ name: 'ios_env', arguments: { openUrl: url } });
    showToast(`已打开链接: ${url}`, 'success');
  } catch (err) {
    showToast(`打开失败: ${String(err)}`, 'error');
  }
});

elBtnApplyFont.addEventListener('click', async () => {
  try {
    await app.callServerTool({ name: 'ios_env', arguments: { contentSize: elSelectFontSize.value } });
    showToast(`已设置字号: ${elSelectFontSize.value}`, 'success');
  } catch (err) {
    showToast(`设置字号失败: ${String(err)}`, 'error');
  }
});

elBtnSendPush.addEventListener('click', async () => {
  const bundleId = elInputPushBundle.value.trim();
  const body = elInputPushBody.value.trim() || 'Test notification from AGY iOS';
  if (!bundleId) {
    showToast('请先填写 Bundle ID', 'error');
    return;
  }
  try {
    await app.callServerTool({ name: 'ios_env', arguments: { push: { bundleId, title: 'AGY iOS', body } } });
    showToast(`已向 ${bundleId} 发送模拟推送`, 'success');
  } catch (err) {
    showToast(`推送失败: ${String(err)}`, 'error');
  }
});

elBtnWdaConnect.addEventListener('click', async () => {
  showToast('正在通过 iproxy 连接 USB 真机 WebDriverAgent…', 'info');
  try {
    const res = await app.callServerTool({ name: 'ios_wda', arguments: { action: 'connect' } });
    const txt = res.content?.find((c) => c.type === 'text') as { text?: string } | undefined;
    showToast(txt?.text || 'WDA 状态已更新', res.isError ? 'error' : 'success', 5000);
    await refreshStatus();
  } catch (err) {
    showToast(`WDA 连接失败: ${String(err)}`, 'error');
  }
});

elBtnWdaDisconnect.addEventListener('click', async () => {
  await app.callServerTool({ name: 'ios_wda', arguments: { action: 'disconnect' } }).catch(() => undefined);
  showToast('已断开 USB 真机隧道', 'info');
  await refreshStatus();
});

elBtnLogStream.addEventListener('click', () => {
  const enable = !currentStatus?.logsStreaming;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'toggle_logs', enable, process: elInputLogProcess.value.trim() }));
  } else {
    showToast('实时日志需要本地 WebSocket 连接，请先恢复连接', 'error');
  }
});
elBtnLogClear.addEventListener('click', () => {
  logBuffer = [];
  renderLogs();
});
elInputLogFilter.addEventListener('input', () => renderLogs());

// ---------------------------------------------------------------------------
// MCP App SDK Lifecycle (register handlers BEFORE connect!)
// ---------------------------------------------------------------------------
app.ontoolresult = (result) => {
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
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    const caps = app.getHostCapabilities();
    if (!caps?.updateModelContext) {
      elBtnPick.classList.add('hidden');
    }

    await refreshStatus();
    statusPollTimer = window.setInterval(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        void refreshStatus();
      }
    }, 8000);
  } catch (err) {
    showToast(`MCP App 初始化失败: ${String(err)}`, 'error');
  }
}

void bootstrap();
void statusPollTimer;
