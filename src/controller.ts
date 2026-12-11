import crypto from 'node:crypto';
import path from 'node:path';
import type { CacheManager } from './cache.js';
import type {
  AgentActionEvent,
  DeviceInfo,
  OcrItem,
  StopCleanResult,
  StreamStatus,
  UiNode,
  UiRow,
  UiSnapshot,
  WdaStatus,
} from './types.js';
import {
  axeCopySelection,
  axePasteText,
  axePressButton,
  axeSwipe,
  axeTapPoint,
  axeTypeText,
  compressUiTree,
  describeUiRaw,
  extractUiRows,
  findNodeByQuery,
  formatSnapshotCompact,
  formatSnapshotDiff,
  getDisplayInfo,
  hitTestNode,
  isAxeAvailable,
  type HardwareButton,
} from './drivers/axe.js';
import { axePool } from './drivers/axe-session.js';
import { findOcrMatch, runVisionOcr } from './drivers/ocr.js';
import {
  applySimulatorEnv,
  bootSimulator,
  buildAndRunProject,
  captureSimulatorScreenshot,
  inspectAppStorage,
  installApp,
  launchApp,
  listInstalledApps,
  listPhysicalDevices,
  listSimulators,
  querySimulatorLogs,
  readHostMacClipboard,
  readSimulatorClipboard,
  rotateSimulatorViaApp,
  shakeSimulator,
  shutdownSimulator,
  terminateApp,
  uninstallApp,
  writeHostMacClipboard,
  writeSimulatorClipboard,
  type AppStorageReport,
  type EnvOptions,
  type InstalledAppInfo,
  type LogQueryOptions,
} from './drivers/simctl.js';
import { runExec } from './utils/exec.js';
import { WdaDriver } from './drivers/wda.js';
import { StreamHub } from './stream/stream-hub.js';

export interface SmartTapInput {
  udid?: string;
  ref?: string;
  id?: string;
  label?: string;
  ocrText?: string;
  rowIndex?: number;
  x?: number;
  y?: number;
  matchIndex?: number;
  holdSec?: number;
  doubleTap?: boolean;
  twoFingers?: boolean;
  isUserAction?: boolean;
}

export interface SmartTapResult {
  tapped: { x: number; y: number };
  method: NonNullable<AgentActionEvent['method']>;
  matchedLabel?: string;
  udid: string;
}

export class IosController {
  public readonly wda: WdaDriver;
  public readonly streamHub: StreamHub;

  private selectedUdid: string | null = null;
  private cachedDevice: { device: DeviceInfo; ts: number } | null = null;
  private lastTapPoint: { x: number; y: number } | null = null;
  private lastSnapshots = new Map<string, UiSnapshot>();
  private lastRows = new Map<string, UiRow[]>();
  private screenshotStore = new Map<
    string,
    { base64: string; mimeType: string; filePath: string; fileName: string; metadataText?: string; ts: number }
  >();

  invalidateDeviceCache(): void {
    this.cachedDevice = null;
  }

  getStoredScreenshot(id: string) {
    if (id === 'latest') {
      let latest:
        | { base64: string; mimeType: string; filePath: string; fileName: string; metadataText?: string; ts: number }
        | undefined;
      for (const v of this.screenshotStore.values()) {
        if (!latest || v.ts > latest.ts) latest = v;
      }
      return latest ?? null;
    }
    return this.screenshotStore.get(id) ?? null;
  }

  private rememberScreenshot(
    base64: string,
    mimeType: string,
    filePath: string,
    metadataText?: string,
  ): { id: string; fileName: string } {
    const fileName = path.basename(filePath);
    const id = `shot_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
    this.screenshotStore.set(id, { base64, mimeType, filePath, fileName, metadataText, ts: Date.now() });
    if (this.screenshotStore.size > 30) {
      const oldestKey = this.screenshotStore.keys().next().value;
      if (oldestKey) this.screenshotStore.delete(oldestKey);
    }
    return { id, fileName };
  }

  attachScreenshotMetadata(id: string, metadataText: string): void {
    const entry = this.screenshotStore.get(id);
    if (entry) {
      entry.metadataText = metadataText;
    }
  }

  constructor(
    public readonly pluginRoot: string,
    public readonly cache: CacheManager,
  ) {
    this.wda = new WdaDriver();
    this.streamHub = new StreamHub(this.cache, this.wda, {
      getActiveDevice: () => this.resolveActiveDevice(),
      onUserTouch: (msg) => this.handleUiCommand(msg),
    });
  }

  async init(): Promise<void> {
    await this.cache.ensureDirs();
    await this.streamHub.startHttpServer();
    const dev = await this.resolveActiveDevice().catch(() => null);
    if (dev) {
      this.streamHub.setActiveDevice(dev);
    }
  }

  async listAllDevices(): Promise<{ simulators: DeviceInfo[]; physical: DeviceInfo[]; activeUdid: string | null }> {
    const [simulators, physical] = await Promise.all([
      listSimulators().catch(() => []),
      listPhysicalDevices(this.cache).catch(() => []),
    ]);

    // Enrich booted simulators with exact AXe logical display points
    const hasAxe = await isAxeAvailable();
    if (hasAxe) {
      await Promise.all(
        simulators
          .filter((s) => s.state === 'Booted')
          .map(async (sim) => {
            const disp = await getDisplayInfo(sim.udid);
            if (disp) {
              sim.logicalWidth = disp.width;
              sim.logicalHeight = disp.height;
              sim.scale = disp.scale;
            }
          }),
      );
    }

    const active = await this.resolveActiveDeviceFromList([...simulators, ...physical]);
    return {
      simulators,
      physical,
      activeUdid: active?.udid ?? null,
    };
  }

  private async resolveActiveDeviceFromList(all: DeviceInfo[], requestedUdid?: string): Promise<DeviceInfo | null> {
    if (requestedUdid) {
      const exact = all.find((d) => d.udid === requestedUdid || d.name.toLowerCase() === requestedUdid.toLowerCase());
      if (exact) return exact;
    }
    if (this.selectedUdid) {
      const prev = all.find((d) => d.udid === this.selectedUdid);
      if (prev && (prev.state === 'Booted' || prev.state === 'Connected')) return prev;
    }
    const bootedSim = all.find((d) => d.kind === 'simulator' && d.state === 'Booted');
    if (bootedSim) return bootedSim;
    const usb = all.find((d) => d.kind === 'physical');
    if (usb) return usb;
    return null;
  }

  async resolveActiveDevice(requestedUdid?: string, forceRefresh = false): Promise<DeviceInfo | null> {
    // Fast-path: return cached active device in < 0.05ms instead of spawning simctl/devicectl on every tap!
    if (
      !forceRefresh &&
      this.cachedDevice &&
      Date.now() - this.cachedDevice.ts < 30_000 &&
      (!requestedUdid ||
        this.cachedDevice.device.udid === requestedUdid ||
        this.cachedDevice.device.name.toLowerCase() === requestedUdid.toLowerCase())
    ) {
      return this.cachedDevice.device;
    }

    const [sims, phys] = await Promise.all([
      listSimulators().catch(() => []),
      listPhysicalDevices(this.cache).catch(() => []),
    ]);
    const dev = await this.resolveActiveDeviceFromList([...sims, ...phys], requestedUdid);
    if (dev && dev.kind === 'simulator' && dev.state === 'Booted') {
      const disp = await getDisplayInfo(dev.udid).catch(() => null);
      if (disp) {
        dev.logicalWidth = disp.width;
        dev.logicalHeight = disp.height;
        dev.scale = disp.scale;
      }
    }
    if (dev) {
      this.selectedUdid = dev.udid;
      this.cachedDevice = { device: dev, ts: Date.now() };
      this.streamHub.setActiveDevice(dev);
    } else {
      this.cachedDevice = null;
    }
    return dev;
  }

  async requireDevice(requestedUdid?: string): Promise<DeviceInfo> {
    const dev = await this.resolveActiveDevice(requestedUdid);
    if (!dev) {
      throw new Error('No booted iOS Simulator or connected iPhone found. Boot a simulator first with `ios_devices(action="boot")`.');
    }
    return dev;
  }

  async selectOrBootDevice(action: 'list' | 'boot' | 'shutdown' | 'select', udid?: string, openSimulatorApp = false) {
    this.invalidateDeviceCache();
    if (action === 'select' && udid) {
      this.selectedUdid = udid;
      const dev = await this.resolveActiveDevice(udid, true);
      if (dev) this.streamHub.setActiveDevice(dev);
    } else if (action === 'boot') {
      let target = udid;
      if (!target) {
        const sims = await listSimulators();
        target = sims.find((s) => s.name.includes('iPhone'))?.udid ?? sims[0]?.udid;
      }
      if (!target) throw new Error('No available iOS Simulator found to boot.');
      await bootSimulator(target, openSimulatorApp);
      this.selectedUdid = target;
      this.streamHub.allowResume();
      await this.resolveActiveDevice(target, true);
    } else if (action === 'shutdown') {
      const dev = await this.resolveActiveDevice(udid, true);
      if (dev && dev.kind === 'simulator') {
        await this.streamHub.stopStreamingOnly();
        await axePool.closeDevice(dev.udid);
        await shutdownSimulator(dev.udid);
        if (this.selectedUdid === dev.udid) this.selectedUdid = null;
        this.invalidateDeviceCache();
      }
    }
    const listing = await this.listAllDevices();
    await this.streamHub.broadcastStatus();
    return listing;
  }

  async snapshotUi(options?: {
    udid?: string;
    includeOcr?: boolean;
    maxNodes?: number;
    interactiveOnly?: boolean;
    filter?: string;
    diff?: boolean;
    verbose?: boolean;
  }): Promise<UiSnapshot & { formatted: string }> {
    const dev = await this.requireDevice(options?.udid);
    const prevSnapshot = this.lastSnapshots.get(dev.udid);
    const hasAxe = await isAxeAvailable();

    let snapshot: UiSnapshot;
    if (hasAxe && dev.kind === 'simulator') {
      const raw = await describeUiRaw(dev.udid);
      snapshot = compressUiTree(dev.udid, raw, {
        maxNodes: options?.maxNodes ?? 160,
        interactiveOnly: options?.interactiveOnly,
        filter: options?.filter,
      });
    } else {
      snapshot = {
        udid: dev.udid,
        logicalWidth: dev.logicalWidth,
        logicalHeight: dev.logicalHeight,
        nodeCount: 0,
        totalRawNodes: 0,
        nodes: [],
      };
    }

    // Automatically attach Vision OCR when requested OR when accessibility tree is sparse (e.g. Flutter canvas)
    const shouldOcr = options?.includeOcr === true || (options?.includeOcr !== false && !options?.filter && snapshot.nodeCount <= 3);
    if (shouldOcr) {
      try {
        const ocr = await this.captureAndOcr(dev);
        snapshot.ocrItems = ocr.items;
        snapshot.logicalWidth = ocr.logicalWidth;
        snapshot.logicalHeight = ocr.logicalHeight;
      } catch {
        // non-fatal if OCR binary unavailable
      }
    }

    // Only update baseline snapshot when not running a filtered subset query
    if (!options?.filter && !options?.interactiveOnly) {
      this.lastSnapshots.set(dev.udid, snapshot);
    }

    const formatted =
      options?.diff && prevSnapshot
        ? formatSnapshotDiff(prevSnapshot, snapshot)
        : formatSnapshotCompact(snapshot, Boolean(options?.verbose));

    return { ...snapshot, formatted };
  }

  async getUiRows(udid?: string): Promise<{ udid: string; rows: UiRow[] }> {
    const snapshot = await this.snapshotUi({ udid, includeOcr: false });
    const rows = extractUiRows(snapshot.nodes);
    this.lastRows.set(snapshot.udid, rows);
    return { udid: snapshot.udid, rows };
  }

  async captureAndOcr(dev: DeviceInfo): Promise<{ items: OcrItem[]; logicalWidth: number; logicalHeight: number; filePath: string }> {
    const shot = await captureSimulatorScreenshot(dev.udid, this.cache, {
      format: 'png',
      bucket: 'ocr',
      deviceName: dev.name,
    });
    const logicalW = dev.logicalWidth || shot.logicalWidth;
    const logicalH = dev.logicalHeight || shot.logicalHeight;
    const res = await runVisionOcr(this.pluginRoot, shot.filePath, logicalW, logicalH);
    return {
      items: res.items,
      logicalWidth: res.logicalWidth,
      logicalHeight: res.logicalHeight,
      filePath: shot.filePath,
    };
  }

  async smartTap(input: SmartTapInput): Promise<SmartTapResult> {
    const dev = await this.requireDevice(input.udid);

    let x: number | undefined = input.x;
    let y: number | undefined = input.y;
    let method: NonNullable<AgentActionEvent['method']> = input.isUserAction ? 'user' : 'coord';
    let matchedLabel: string | undefined;

    if (typeof input.rowIndex === 'number') {
      let rows = this.lastRows.get(dev.udid);
      if (!rows) {
        const res = await this.getUiRows(dev.udid);
        rows = res.rows;
      }
      const row = rows.find((r) => r.index === input.rowIndex);
      if (!row) {
        throw new Error(`Row index ${input.rowIndex} not found (available: 0..${Math.max(0, rows.length - 1)}).`);
      }
      x = row.centerX;
      y = row.centerY;
      method = 'row';
      matchedLabel = row.text.slice(0, 60);
    } else if (input.ref || input.id || input.label) {
      let snap = this.lastSnapshots.get(dev.udid);
      // Always refresh snapshot for id/label queries; reuse cached snapshot for @ref unless missing
      if (!snap || input.id || input.label) {
        snap = await this.snapshotUi({ udid: dev.udid, includeOcr: false });
      }
      const found = findNodeByQuery(snap.nodes, {
        ref: input.ref,
        id: input.id,
        label: input.label,
        matchIndex: input.matchIndex,
      });

      if (found) {
        x = found.centerX;
        y = found.centerY;
        method = input.ref ? 'ref' : input.id ? 'id' : 'label';
        matchedLabel = found.label ?? found.title ?? found.identifier ?? found.ref;
      } else if (input.label) {
        // Automatic Vision OCR fallback when accessibility label isn't found!
        const ocr = await this.captureAndOcr(dev);
        const match = findOcrMatch(ocr.items, input.label, input.matchIndex ?? 0);
        if (!match) {
          throw new Error(`Element "${input.label}" not found in Accessibility Tree or Vision OCR.`);
        }
        x = match.centerX;
        y = match.centerY;
        method = 'ocr';
        matchedLabel = match.text;
      } else {
        throw new Error(`Element ${input.ref ?? input.id} not found in current UI snapshot.`);
      }
    } else if (input.ocrText) {
      const ocr = await this.captureAndOcr(dev);
      const match = findOcrMatch(ocr.items, input.ocrText, input.matchIndex ?? 0);
      if (!match) {
        throw new Error(`Text "${input.ocrText}" not found by Apple Vision OCR on current screen.`);
      }
      x = match.centerX;
      y = match.centerY;
      method = 'ocr';
      matchedLabel = match.text;
    }

    if (typeof x !== 'number' || typeof y !== 'number') {
      throw new Error('Provide one of: ref, id, label, ocrText, rowIndex, or (x, y).');
    }

    if (dev.kind === 'physical' && this.wda.getStatus().connected) {
      await this.wda.tap(x, y);
      if (!input.isUserAction) method = 'wda';
    } else {
      await axeTapPoint(dev.udid, x, y, {
        holdSec: input.holdSec,
        count: input.doubleTap ? 2 : 1,
        touches: input.twoFingers ? 2 : 1,
      });
    }

    this.lastTapPoint = { x, y };

    this.streamHub.broadcastAgentAction({
      id: crypto.randomBytes(4).toString('hex'),
      kind: 'tap',
      x,
      y,
      label: matchedLabel,
      method,
      ts: Date.now(),
    });

    return { tapped: { x, y }, method, matchedLabel, udid: dev.udid };
  }

  async swipe(input: {
    udid?: string;
    direction?: 'up' | 'down' | 'left' | 'right';
    x1?: number;
    y1?: number;
    x2?: number;
    y2?: number;
    durationSec?: number;
    isUserAction?: boolean;
  }): Promise<{ from: { x: number; y: number }; to: { x: number; y: number }; udid: string }> {
    const dev = await this.requireDevice(input.udid);
    const w = dev.logicalWidth || 393;
    const h = dev.logicalHeight || 852;

    let x1 = input.x1;
    let y1 = input.y1;
    let x2 = input.x2;
    let y2 = input.y2;

    if (input.direction) {
      const cx = w / 2;
      const cy = h / 2;
      if (input.direction === 'up') {
        // Scroll down (finger moves bottom -> top)
        x1 = cx; y1 = h * 0.75; x2 = cx; y2 = h * 0.25;
      } else if (input.direction === 'down') {
        x1 = cx; y1 = h * 0.28; x2 = cx; y2 = h * 0.78;
      } else if (input.direction === 'left') {
        x1 = w * 0.85; y1 = cy; x2 = w * 0.15; y2 = cy;
      } else if (input.direction === 'right') {
        x1 = w * 0.15; y1 = cy; x2 = w * 0.85; y2 = cy;
      }
    }

    if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) {
      throw new Error('Provide either direction (up/down/left/right) or explicit (x1, y1, x2, y2).');
    }

    const dur = input.durationSec ?? 0.35;
    if (dev.kind === 'physical' && this.wda.getStatus().connected) {
      await this.wda.swipe(x1, y1, x2, y2, dur);
    } else {
      await axeSwipe(dev.udid, x1, y1, x2, y2, dur);
    }

    this.streamHub.broadcastAgentAction({
      id: crypto.randomBytes(4).toString('hex'),
      kind: 'swipe',
      x: x1,
      y: y1,
      x2,
      y2,
      label: input.direction ? `swipe ${input.direction}` : 'swipe',
      method: input.isUserAction ? 'user' : 'coord',
      ts: Date.now(),
    });

    return { from: { x: x1, y: y1 }, to: { x: x2, y: y2 }, udid: dev.udid };
  }

  async typeOrButton(input: { udid?: string; text?: string; button?: HardwareButton; isUserAction?: boolean }): Promise<string> {
    const dev = await this.requireDevice(input.udid);
    const actions: string[] = [];

    if (input.text) {
      if (dev.kind === 'physical' && this.wda.getStatus().connected) {
        await this.wda.type(input.text);
      } else {
        // Pause clipboard auto-sync briefly so lossless Chinese input doesn't echo to Mac clipboard
        this.streamHub.pauseClipboardSync(2000);
        await axeTypeText(dev.udid, input.text, { focusPoint: this.lastTapPoint });
      }
      actions.push(`typed "${input.text}"`);
      this.streamHub.broadcastAgentAction({
        id: crypto.randomBytes(4).toString('hex'),
        kind: 'type',
        label: input.text.slice(0, 32),
        method: input.isUserAction ? 'user' : 'coord',
        ts: Date.now(),
      });
    }

    if (input.button) {
      if (dev.kind === 'physical' && this.wda.getStatus().connected && input.button === 'home') {
        await this.wda.home();
      } else {
        await axePressButton(dev.udid, input.button);
      }
      actions.push(`pressed ${input.button}`);
      this.streamHub.broadcastAgentAction({
        id: crypto.randomBytes(4).toString('hex'),
        kind: 'button',
        label: input.button,
        method: input.isUserAction ? 'user' : 'coord',
        ts: Date.now(),
      });
    }

    return actions.join(', ') || 'No action performed';
  }

  async takeScreenshot(options?: { udid?: string; format?: 'jpeg' | 'png'; fullRes?: boolean }) {
    const dev = await this.requireDevice(options?.udid);
    const fullRes = options?.fullRes === true;

    // Fast path (~2ms, ~25KB, ~4-6x fewer multimodal tokens): reuse fresh live stream frame when fullRes is not needed
    if (!fullRes && (options?.format ?? 'jpeg') === 'jpeg' && dev.kind === 'simulator') {
      const liveBuf = this.streamHub.getLatestFrameBuffer(1500);
      if (liveBuf) {
        const filePath = await this.cache.createFilePath('screenshots', 'ios', '.jpg');
        const fs = await import('node:fs/promises');
        await fs.writeFile(filePath, liveBuf);
        void this.cache.pruneBucket('screenshots', 50).catch(() => undefined);
        const base64 = liveBuf.toString('base64');
        const meta = `[iOS Simulator Screenshot]\nDevice: ${dev.name} (${dev.runtime}, ${dev.logicalWidth}x${dev.logicalHeight}pt)\nFile: ${filePath}`;
        const stored = this.rememberScreenshot(base64, 'image/jpeg', filePath, meta);
        return {
          udid: dev.udid,
          resourceId: stored.id,
          fileName: stored.fileName,
          filePath,
          base64,
          mimeType: 'image/jpeg',
          logicalWidth: dev.logicalWidth,
          logicalHeight: dev.logicalHeight,
          bytes: liveBuf.length,
          mode: 'fast-stream' as const,
        };
      }
    }

    if (dev.kind === 'physical' && this.wda.getStatus().connected) {
      const b64 = await this.wda.screenshotBase64();
      const buf = Buffer.from(b64, 'base64');
      const filePath = await this.cache.createFilePath('screenshots', 'ios', '.png');
      const fs = await import('node:fs/promises');
      await fs.writeFile(filePath, buf);
      const meta = `[iOS Device Screenshot]\nDevice: ${dev.name} (${dev.runtime}, ${dev.logicalWidth}x${dev.logicalHeight}pt)\nFile: ${filePath}`;
      const stored = this.rememberScreenshot(b64, 'image/png', filePath, meta);
      return {
        udid: dev.udid,
        resourceId: stored.id,
        fileName: stored.fileName,
        filePath,
        base64: b64,
        mimeType: 'image/png',
        logicalWidth: dev.logicalWidth,
        logicalHeight: dev.logicalHeight,
        bytes: buf.length,
        mode: 'full' as const,
      };
    }

    const format = options?.format ?? 'jpeg';
    const shot = await captureSimulatorScreenshot(dev.udid, this.cache, {
      format,
      bucket: 'screenshots',
      deviceName: dev.name,
    });

    let finalBuf = shot.buffer;
    let mode: 'fast-sips' | 'full' = 'full';
    // When fullRes=false and stream wasn't running, downscale via macOS native `sips` (~60ms) to cut vision tokens ~4-6x
    if (!fullRes && format === 'jpeg') {
      const res = await runExec('sips', ['-Z', '640', '-s', 'formatOptions', '70', shot.filePath], {
        allowFailure: true,
        timeoutMs: 5_000,
      });
      if (res.exitCode === 0) {
        const fs = await import('node:fs/promises');
        finalBuf = await fs.readFile(shot.filePath);
        mode = 'fast-sips';
      }
    }

    const base64 = finalBuf.toString('base64');
    const mimeType = format === 'png' ? 'image/png' : 'image/jpeg';
    const lw = dev.logicalWidth || shot.logicalWidth;
    const lh = dev.logicalHeight || shot.logicalHeight;
    const meta = `[iOS Simulator Screenshot]\nDevice: ${dev.name} (${dev.runtime}, ${lw}x${lh}pt)\nFile: ${shot.filePath}`;
    const stored = this.rememberScreenshot(base64, mimeType, shot.filePath, meta);
    return {
      udid: dev.udid,
      resourceId: stored.id,
      fileName: stored.fileName,
      filePath: shot.filePath,
      base64,
      mimeType,
      logicalWidth: lw,
      logicalHeight: lh,
      bytes: finalBuf.length,
      mode,
    };
  }

  /**
   * Execute multiple UI steps in a single round-trip (eliminating N LLM turns & prompt re-sends).
   */
  async executeBatch(input: {
    udid?: string;
    steps: Array<{
      tap?: Omit<SmartTapInput, 'udid' | 'isUserAction'>;
      swipe?: { direction?: 'up' | 'down' | 'left' | 'right'; x1?: number; y1?: number; x2?: number; y2?: number; durationSec?: number };
      type?: string;
      button?: HardwareButton;
      waitMs?: number;
      env?: EnvOptions;
    }>;
    returnSnapshot?: 'none' | 'diff' | 'full';
  }): Promise<{ summary: string; snapshotText?: string }> {
    const dev = await this.requireDevice(input.udid);
    const logs: string[] = [];

    for (let i = 0; i < input.steps.length; i++) {
      const step = input.steps[i];
      if (step.tap) {
        const r = await this.smartTap({ ...step.tap, udid: dev.udid });
        logs.push(`${i + 1}:tap(${Math.round(r.tapped.x)},${Math.round(r.tapped.y)} ${r.method})`);
      } else if (step.swipe) {
        await this.swipe({ ...step.swipe, udid: dev.udid });
        logs.push(`${i + 1}:swipe(${step.swipe.direction ?? 'xy'})`);
      } else if (step.type !== undefined) {
        await this.typeOrButton({ udid: dev.udid, text: step.type });
        logs.push(`${i + 1}:type("${step.type.slice(0, 16)}")`);
      } else if (step.button) {
        await this.typeOrButton({ udid: dev.udid, button: step.button });
        logs.push(`${i + 1}:btn(${step.button})`);
      } else if (step.env) {
        const r = await this.setEnv({ ...step.env, udid: dev.udid });
        logs.push(`${i + 1}:env(${r.applied.join(',')})`);
      } else if (typeof step.waitMs === 'number') {
        const ms = Math.max(0, Math.min(step.waitMs, 10_000));
        await new Promise((r) => setTimeout(r, ms));
        logs.push(`${i + 1}:wait(${ms}ms)`);
      }
    }

    const mode = input.returnSnapshot ?? 'diff';
    let snapshotText: string | undefined;
    if (mode !== 'none') {
      const snap = await this.snapshotUi({ udid: dev.udid, diff: mode === 'diff', includeOcr: false });
      snapshotText = snap.formatted;
    }

    return {
      summary: `OK [${logs.join(' -> ')}]`,
      snapshotText,
    };
  }

  async pickElementAt(x: number, y: number, udid?: string): Promise<{
    x: number;
    y: number;
    node: UiNode | null;
    ocrHit: OcrItem | null;
    screenshotId: string;
    fileName: string;
    screenshotPath: string;
    screenshotBase64: string;
    summary: string;
    device: DeviceInfo;
  }> {
    const dev = await this.requireDevice(udid);
    const snap = await this.snapshotUi({ udid: dev.udid, includeOcr: false });
    const node = hitTestNode(snap.nodes, x, y);
    let ocrHit: OcrItem | null = null;
    if (!node) {
      try {
        const ocr = await this.captureAndOcr(dev);
        ocrHit =
          ocr.items.find((i) => x >= i.x - 6 && x <= i.x + i.width + 6 && y >= i.y - 6 && y <= i.y + i.height + 6) ??
          null;
      } catch {
        // ignore
      }
    }
    const shot = await this.takeScreenshot({ udid: dev.udid, format: 'jpeg' });
    const rx = Math.round(x * 10) / 10;
    const ry = Math.round(y * 10) / 10;
    const summary = [
      `[iOS Simulator Selected Element]`,
      `Device: ${dev.name} (${dev.runtime}, ${dev.logicalWidth}x${dev.logicalHeight}pt)`,
      `Tap Point: (${rx}, ${ry})`,
      node
        ? `Accessibility Node: ${node.ref} ${node.type} label=${JSON.stringify(node.label ?? '')} id=${JSON.stringify(node.identifier ?? '')} frame=[${node.x},${node.y},${node.width}x${node.height}]`
        : ocrHit
          ? `Vision OCR Text: "${ocrHit.text}"`
          : `No accessibility node at point (coordinates only)`,
      `Screenshot File: ${shot.filePath}`,
    ].join('\n');
    this.attachScreenshotMetadata(shot.resourceId, summary);

    return {
      x: rx,
      y: ry,
      node,
      ocrHit,
      screenshotId: shot.resourceId,
      fileName: shot.fileName,
      screenshotPath: shot.filePath,
      screenshotBase64: shot.base64,
      summary,
      device: dev,
    };
  }

  async rotate(direction: 'left' | 'right' = 'right', udid?: string): Promise<{ udid: string; logicalWidth: number; logicalHeight: number; method: string }> {
    const dev = await this.requireDevice(udid);
    // Try AXe rotate first (works for physical devices and iPhone Duo)
    const axeRes = await runExec('axe', ['rotate', direction, '--udid', dev.udid], {
      allowFailure: true,
      timeoutMs: 6_000,
    });
    let method = 'axe';
    if (axeRes.exitCode !== 0) {
      if (dev.kind !== 'simulator') {
        throw new Error(axeRes.stderr || 'Failed to rotate physical device.');
      }
      await rotateSimulatorViaApp(direction);
      method = 'simulator-menu';
    }
    // Wait briefly for orientation animation and re-read display dimensions
    await new Promise((r) => setTimeout(r, 450));
    const disp = await getDisplayInfo(dev.udid).catch(() => null);
    if (disp) {
      dev.logicalWidth = disp.width;
      dev.logicalHeight = disp.height;
      dev.scale = disp.scale;
      this.streamHub.setActiveDevice(dev);
    }
    await this.streamHub.broadcastStatus();
    return {
      udid: dev.udid,
      logicalWidth: dev.logicalWidth,
      logicalHeight: dev.logicalHeight,
      method,
    };
  }

  async shake(udid?: string): Promise<string> {
    const dev = await this.requireDevice(udid);
    if (dev.kind !== 'simulator') {
      throw new Error('Shake gesture is supported on iOS Simulators.');
    }
    await shakeSimulator(dev.udid);
    return `Triggered shake on ${dev.name}`;
  }

  async pasteIntoFocusedField(text?: string, udid?: string): Promise<{ text: string; method: string }> {
    const dev = await this.requireDevice(udid);
    const payload = text !== undefined ? text : await readHostMacClipboard();
    if (dev.kind === 'physical' && this.wda.getStatus().connected) {
      await this.wda.type(payload);
      return { text: payload, method: 'wda' };
    }
    this.streamHub.pauseClipboardSync(2000);
    const res = await axePasteText(dev.udid, payload, {
      restoreClipboard: false,
      focusPoint: this.lastTapPoint,
    });
    return { text: payload, method: res.method };
  }

  async copyFromFocusedFieldToMac(udid?: string): Promise<{ text: string }> {
    const dev = await this.requireDevice(udid);
    if (dev.kind !== 'simulator') {
      throw new Error('复制同步目前仅支持 iOS 模拟器。');
    }
    await axeCopySelection(dev.udid);
    const text = await readSimulatorClipboard(dev.udid);
    await writeHostMacClipboard(text);
    return { text };
  }

  async setAutoSyncClipboard(enabled: boolean): Promise<boolean> {
    return this.streamHub.setAutoSyncClipboard(enabled);
  }

  async syncClipboard(
    action: 'get' | 'set' | 'push_mac' | 'pull_to_mac',
    text?: string,
    udid?: string,
  ): Promise<{ text: string; message: string }> {
    const dev = await this.requireDevice(udid);
    if (dev.kind !== 'simulator') {
      throw new Error('剪贴板同步目前仅支持 iOS 模拟器。');
    }
    if (action === 'set') {
      const value = text ?? '';
      await writeSimulatorClipboard(dev.udid, value);
      return { text: value, message: `已写入 ${value.length} 个字符到模拟器剪贴板` };
    }
    if (action === 'push_mac') {
      const macText = await readHostMacClipboard();
      await writeSimulatorClipboard(dev.udid, macText);
      return { text: macText, message: `已将 Mac 剪贴板（${macText.length} 字符）同步到模拟器` };
    }
    if (action === 'pull_to_mac') {
      const simText = await readSimulatorClipboard(dev.udid);
      await writeHostMacClipboard(simText);
      return { text: simText, message: `已将模拟器剪贴板（${simText.length} 字符）复制到 Mac` };
    }
    const simText = await readSimulatorClipboard(dev.udid);
    return { text: simText, message: `已读取模拟器剪贴板（${simText.length} 字符）` };
  }

  async setEnv(opts: EnvOptions & { udid?: string }): Promise<{ udid: string; applied: string[] }> {
    const dev = await this.requireDevice(opts.udid);
    if (dev.kind !== 'simulator') {
      throw new Error('Environment overrides (dark mode, status bar, push, permissions) are supported on iOS Simulators.');
    }
    const applied = await applySimulatorEnv(dev.udid, this.cache, opts);
    return { udid: dev.udid, applied };
  }

  async getLogs(opts?: LogQueryOptions & { udid?: string }): Promise<{ udid: string; lines: string[] }> {
    const dev = await this.requireDevice(opts?.udid);
    if (dev.kind !== 'simulator') {
      throw new Error('Unified log query via simctl is supported on iOS Simulators.');
    }
    const lines = await querySimulatorLogs(dev.udid, opts);
    return { udid: dev.udid, lines };
  }

  async inspectStorage(bundleId: string, udid?: string): Promise<AppStorageReport> {
    const dev = await this.requireDevice(udid);
    if (dev.kind !== 'simulator') {
      throw new Error('App container inspection is supported on iOS Simulators.');
    }
    return inspectAppStorage(dev.udid, bundleId);
  }

  async manageApp(input: {
    udid?: string;
    action: 'list' | 'launch' | 'terminate' | 'install' | 'uninstall' | 'build_and_run';
    bundleId?: string;
    appPath?: string;
    projectDir?: string;
    scheme?: string;
    flavor?: string;
    userOnly?: boolean;
  }): Promise<{ udid: string; summary: string; apps?: InstalledAppInfo[] }> {
    const dev = await this.requireDevice(input.udid);
    if (input.action === 'list') {
      const apps = await listInstalledApps(dev.udid, input.userOnly !== false);
      return { udid: dev.udid, summary: `Found ${apps.length} apps`, apps };
    }
    if (input.action === 'launch') {
      if (!input.bundleId) throw new Error('bundleId is required for action="launch"');
      const out = await launchApp(dev.udid, input.bundleId);
      return { udid: dev.udid, summary: `Launched ${input.bundleId}: ${out}` };
    }
    if (input.action === 'terminate') {
      if (!input.bundleId) throw new Error('bundleId is required for action="terminate"');
      await terminateApp(dev.udid, input.bundleId);
      return { udid: dev.udid, summary: `Terminated ${input.bundleId}` };
    }
    if (input.action === 'install') {
      if (!input.appPath) throw new Error('appPath is required for action="install"');
      await installApp(dev.udid, input.appPath);
      return { udid: dev.udid, summary: `Installed ${input.appPath}` };
    }
    if (input.action === 'uninstall') {
      if (!input.bundleId) throw new Error('bundleId is required for action="uninstall"');
      await uninstallApp(dev.udid, input.bundleId);
      return { udid: dev.udid, summary: `Uninstalled ${input.bundleId}` };
    }
    if (input.action === 'build_and_run') {
      if (!input.projectDir) throw new Error('projectDir is required for action="build_and_run"');
      const res = await buildAndRunProject(dev.udid, input.projectDir, {
        scheme: input.scheme,
        bundleId: input.bundleId,
        flavor: input.flavor,
      });
      return { udid: dev.udid, summary: res.summary };
    }
    throw new Error(`Unknown app action: ${String(input.action)}`);
  }

  async connectWda(options: { udid?: string; wdaPort?: number; mjpegPort?: number }): Promise<WdaStatus> {
    let targetUdid = options.udid;
    let targetName: string | undefined;
    if (!targetUdid) {
      const phys = await listPhysicalDevices(this.cache);
      if (phys.length === 0) {
        throw new Error('No USB-connected physical iPhone/iPad detected via `xcrun devicectl`.');
      }
      targetUdid = phys[0].udid;
      targetName = phys[0].name;
    }
    const status = await this.wda.connect({
      udid: targetUdid,
      deviceName: targetName,
      wdaPort: options.wdaPort,
      mjpegPort: options.mjpegPort,
    });
    if (status.connected) {
      this.selectedUdid = targetUdid;
      this.streamHub.allowResume();
      await this.resolveActiveDevice(targetUdid);
    }
    await this.streamHub.broadcastStatus();
    return status;
  }

  async disconnectWda(): Promise<WdaStatus> {
    await this.wda.disconnect();
    await this.streamHub.broadcastStatus();
    return this.wda.getStatus();
  }

  async stopAndClean(options?: { shutdownSimulator?: boolean; shutdownAll?: boolean; udid?: string }): Promise<StopCleanResult> {
    this.screenshotStore.clear();
    this.invalidateDeviceCache();
    this.selectedUdid = null;
    return this.streamHub.stopAllAndClean(options);
  }

  async getStatus(): Promise<StreamStatus> {
    return this.streamHub.getStatus();
  }

  private async handleUiCommand(msg: Record<string, unknown>): Promise<void> {
    const type = String(msg.type ?? '');
    if (type === 'touch_tap' && typeof msg.x === 'number' && typeof msg.y === 'number') {
      await this.smartTap({ x: msg.x, y: msg.y, isUserAction: true });
    } else if (
      type === 'touch_swipe' &&
      typeof msg.x1 === 'number' &&
      typeof msg.y1 === 'number' &&
      typeof msg.x2 === 'number' &&
      typeof msg.y2 === 'number'
    ) {
      await this.swipe({
        x1: msg.x1,
        y1: msg.y1,
        x2: msg.x2,
        y2: msg.y2,
        durationSec: typeof msg.durationSec === 'number' ? msg.durationSec : 0.25,
        isUserAction: true,
      });
    } else if (type === 'button' && typeof msg.button === 'string') {
      await this.typeOrButton({ button: msg.button as HardwareButton, isUserAction: true });
    } else if (type === 'type' && typeof msg.text === 'string') {
      await this.typeOrButton({ text: msg.text, isUserAction: true });
    } else if (type === 'paste') {
      await this.pasteIntoFocusedField(typeof msg.text === 'string' ? msg.text : undefined);
    } else if (type === 'copy_to_mac') {
      await this.copyFromFocusedFieldToMac();
    }
  }

  async dispose(): Promise<void> {
    await this.streamHub.dispose();
  }
}
