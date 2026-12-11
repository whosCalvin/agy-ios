import http from 'node:http';
import type { ChildProcess } from 'node:child_process';
import { WebSocketServer, WebSocket } from 'ws';
import type { CacheManager } from '../cache.js';
import type { WdaDriver } from '../drivers/wda.js';
import type { AgentActionEvent, DeviceInfo, StopCleanResult, StreamMetrics, StreamStatus } from '../types.js';
import { isAxeAvailable } from '../drivers/axe.js';
import { axePool } from '../drivers/axe-session.js';
import {
  captureSimulatorScreenshot,
  getSimulatorAppearance,
  readHostMacClipboard,
  readSimulatorClipboard,
  shutdownAllSimulators,
  shutdownSimulator,
  writeHostMacClipboard,
  writeSimulatorClipboard,
} from '../drivers/simctl.js';
import { killProcessSafely, spawnManaged } from '../utils/exec.js';
import { formatBytes } from '../cache.js';

export interface StreamHubCallbacks {
  getActiveDevice: () => Promise<DeviceInfo | null>;
  onUserTouch?: (msg: Record<string, unknown>) => Promise<void>;
}

const MJPEG_BOUNDARY = 'agyiosframe';

/**
 * Ultra-fast strided FNV-1a hash + length check for JPEG frame deduplication (< 0.04ms).
 */
export function fastFrameSignature(frame: Buffer): string {
  const len = frame.length;
  let hash = 0x811c9dc5;
  const samples = 96;
  const step = Math.max(1, Math.floor(len / samples));
  for (let i = 0; i < len; i += step) {
    hash ^= frame[i];
    hash = Math.imul(hash, 0x01000193);
  }
  // Always mix tail bytes where JPEG entropy often differs
  const tailStart = Math.max(0, len - 32);
  for (let i = tailStart; i < len; i++) {
    hash ^= frame[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return `${len}:${(hash >>> 0).toString(16)}`;
}

/**
 * Pure parser for `axe stream-video --format raw` (4-byte big-endian length + JPEG frame).
 */
export class RawFrameDecoder {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Buffer[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    const frames: Buffer[] = [];

    while (this.buf.length >= 4) {
      const frameLen = this.buf.readUInt32BE(0);
      // Guard against corrupt length (> 25 MB)
      if (frameLen === 0 || frameLen > 25 * 1024 * 1024) {
        this.buf = Buffer.alloc(0);
        break;
      }
      if (this.buf.length < 4 + frameLen) {
        break;
      }
      const frame = Buffer.from(this.buf.subarray(4, 4 + frameLen));
      frames.push(frame);
      this.buf = this.buf.subarray(4 + frameLen);
    }

    return frames;
  }

  reset(): void {
    this.buf = Buffer.alloc(0);
  }
}

export class StreamHub {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private port = 0;

  private mjpegClients = new Set<http.ServerResponse>();
  private wsClients = new Set<WebSocket>();

  private streamProc: ChildProcess | null = null;
  private fallbackTimer: NodeJS.Timeout | null = null;
  private fallbackBusy = false;
  private logProc: ChildProcess | null = null;
  private logBatchBuffer: string[] = [];
  private logBatchTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private clipSyncTimer: NodeJS.Timeout | null = null;
  private clipSyncBusy = false;
  private autoSyncClipboard = true;
  private clipSyncPausedUntil = 0;
  private lastMacClip: string | null = null;
  private lastSimClip: string | null = null;

  private decoder = new RawFrameDecoder();
  private latestFrame: Buffer | null = null;
  private latestFrameTs = 0;
  private lastFrameSig = '';
  private sentFrames = 0;
  private skippedStaticFrames = 0;
  private savedBytes = 0;
  private avgFrameBytes = 0;
  private fpsWindowTimestamps: number[] = [];
  private engine: StreamStatus['engine'] = 'none';
  private activeDevice: DeviceInfo | null = null;
  private manuallyStopped = false;
  private lastError: string | undefined;

  constructor(
    private readonly cache: CacheManager,
    private readonly wda: WdaDriver,
    private readonly callbacks: StreamHubCallbacks,
  ) {}

  getPort(): number {
    return this.port;
  }

  getHttpOrigin(): string {
    return this.port > 0 ? `http://127.0.0.1:${this.port}` : '';
  }

  getWsOrigin(): string {
    return this.port > 0 ? `ws://127.0.0.1:${this.port}` : '';
  }

  getStreamUrl(): string {
    return this.port > 0 ? `http://127.0.0.1:${this.port}/stream.mjpeg` : '';
  }

  setActiveDevice(device: DeviceInfo | null): void {
    const changed = device?.udid !== this.activeDevice?.udid;
    this.activeDevice = device;
    if (changed && this.isStreaming()) {
      void this.restartStream().catch((err) => {
        process.stderr.write(`[agy-ios] restartStream error: ${String(err)}\n`);
      });
    }
  }

  isStreaming(): boolean {
    return Boolean(this.streamProc && this.streamProc.exitCode === null) || Boolean(this.fallbackTimer);
  }

  getActiveProcesses(): string[] {
    const list: string[] = [];
    if (this.streamProc && this.streamProc.exitCode === null) {
      list.push(`axe:stream-video(${this.activeDevice?.name ?? 'sim'})`);
    }
    if (this.fallbackTimer) {
      list.push(`simctl:mjpeg-poll`);
    }
    if (this.logProc && this.logProc.exitCode === null) {
      list.push('simctl:log-stream');
    }
    if (this.clipSyncTimer) {
      list.push('clipboard:auto-sync');
    }
    list.push(...axePool.getActiveNames());
    list.push(...this.wda.getActiveProcessNames());
    return list;
  }

  getLatestFrameBuffer(maxAgeMs = 1500): Buffer | null {
    if (!this.latestFrame) return null;
    if (Date.now() - this.latestFrameTs > maxAgeMs) return null;
    return this.latestFrame;
  }

  getMetrics(): StreamMetrics {
    const now = Date.now();
    while (this.fpsWindowTimestamps.length > 0 && now - this.fpsWindowTimestamps[0] > 1000) {
      this.fpsWindowTimestamps.shift();
    }
    return {
      fps: this.fpsWindowTimestamps.length,
      avgFrameBytes: Math.round(this.avgFrameBytes),
      sentFrames: this.sentFrames,
      skippedStaticFrames: this.skippedStaticFrames,
      savedBytes: this.savedBytes,
    };
  }

  async getStatus(): Promise<StreamStatus> {
    if (!this.activeDevice && !this.manuallyStopped) {
      this.activeDevice = await this.callbacks.getActiveDevice().catch(() => null);
    }
    const cache = await this.cache.getStats();
    let state: StreamStatus['state'] = 'idle';
    if (this.manuallyStopped) {
      state = 'stopped';
    } else if (this.isStreaming()) {
      state = 'streaming';
    } else if (this.lastError) {
      state = 'error';
    }

    const appearance =
      this.activeDevice && this.activeDevice.kind === 'simulator' && !this.manuallyStopped
        ? await getSimulatorAppearance(this.activeDevice.udid).catch(() => null)
        : null;

    return {
      state,
      engine: this.engine,
      httpOrigin: this.getHttpOrigin(),
      wsOrigin: this.getWsOrigin(),
      streamUrl: this.getStreamUrl(),
      activeDevice: this.activeDevice,
      activeProcesses: this.getActiveProcesses(),
      cache,
      wda: this.wda.getStatus(),
      logsStreaming: Boolean(this.logProc && this.logProc.exitCode === null),
      autoSyncClipboard: this.autoSyncClipboard,
      appearance,
      manuallyStopped: this.manuallyStopped,
      metrics: this.getMetrics(),
      lastError: this.lastError,
    };
  }

  async startHttpServer(preferredPort = Number(process.env.AGY_IOS_STREAM_PORT) || 18421): Promise<number> {
    if (this.server && this.port > 0) return this.port;

    const createServer = () =>
      http.createServer((req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname === '/health') {
          void this.getStatus()
            .then((status) => {
              if (res.writableEnded || res.destroyed) return;
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(status));
            })
            .catch(() => {
              if (!res.writableEnded && !res.destroyed) {
                res.writeHead(500);
                res.end('Internal Error');
              }
            });
          return;
        }

        if (url.pathname === '/frame.jpg') {
          if (this.latestFrame) {
            res.writeHead(200, {
              'Content-Type': 'image/jpeg',
              'Content-Length': String(this.latestFrame.length),
            });
            res.end(this.latestFrame);
          } else {
            res.writeHead(204);
            res.end();
          }
          return;
        }

        if (url.pathname === '/stream.mjpeg') {
          this.handleMjpegClient(req, res);
          return;
        }

        res.writeHead(404);
        res.end('Not Found');
      });

    const listenOn = (port: number): Promise<number> =>
      new Promise((resolve, reject) => {
        const srv = createServer();
        srv.once('error', reject);
        srv.listen(port, '127.0.0.1', () => {
          srv.removeListener('error', reject);
          const addr = srv.address();
          const bound = typeof addr === 'object' && addr ? addr.port : port;
          this.server = srv;
          this.port = bound;
          resolve(bound);
        });
      });

    try {
      await listenOn(preferredPort);
    } catch {
      await listenOn(0);
    }

    this.server!.on('error', (err) => {
      process.stderr.write(`[agy-ios] HTTP stream server error: ${err.message}\n`);
    });

    this.wss = new WebSocketServer({ server: this.server!, path: '/ws' });
    this.wss.on('error', (err) => {
      process.stderr.write(`[agy-ios] WebSocketServer error: ${err.message}\n`);
    });
    this.wss.on('connection', (ws) => this.handleWsClient(ws));

    return this.port;
  }

  private handleMjpegClient(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.clearIdleTimer();
    res.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${MJPEG_BOUNDARY}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'close',
      Pragma: 'no-cache',
      'Access-Control-Allow-Origin': '*',
    });

    this.mjpegClients.add(res);

    if (this.latestFrame) {
      this.writeMjpegFrame(res, this.latestFrame);
    }

    if (!this.manuallyStopped && !this.isStreaming()) {
      void this.ensureStreaming().catch((err) => {
        process.stderr.write(`[agy-ios] ensureStreaming (mjpeg) error: ${String(err)}\n`);
      });
    }

    req.on('close', () => {
      this.mjpegClients.delete(res);
      this.scheduleIdleCheck();
    });
  }

  private safeWsSend(ws: WebSocket, data: string | Buffer, binary = false): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(data, binary ? { binary: true } : {}, (err) => {
        if (err) {
          this.wsClients.delete(ws);
        }
      });
    } catch {
      this.wsClients.delete(ws);
    }
  }

  private handleWsClient(ws: WebSocket): void {
    this.clearIdleTimer();
    this.wsClients.add(ws);

    ws.on('error', (err) => {
      process.stderr.write(`[agy-ios] WS client error: ${err.message}\n`);
      this.wsClients.delete(ws);
      this.scheduleIdleCheck();
    });

    void this.getStatus()
      .then((status) => {
        this.safeWsSend(ws, JSON.stringify({ type: 'status', data: status }));
      })
      .catch(() => undefined);

    // Immediately paint latest cached frame over binary WS for instant first frame
    if (this.latestFrame) {
      this.safeWsSend(ws, this.latestFrame, true);
    }
    if (!this.manuallyStopped && !this.isStreaming()) {
      void this.ensureStreaming().catch((err) => {
        process.stderr.write(`[agy-ios] ensureStreaming (ws) error: ${String(err)}\n`);
      });
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as Record<string, unknown>;
        void this.handleWsMessage(msg).catch((err) => {
          process.stderr.write(`[agy-ios] WS message handler error (${String(msg.type ?? '')}): ${String(err)}\n`);
        });
      } catch {
        // ignore malformed message
      }
    });

    ws.on('close', () => {
      this.wsClients.delete(ws);
      this.scheduleIdleCheck();
    });
  }

  private async handleWsMessage(msg: Record<string, unknown>): Promise<void> {
    const type = String(msg.type ?? '');
    if (type === 'start_stream') {
      this.manuallyStopped = false;
      this.lastError = undefined;
      await this.ensureStreaming();
      await this.broadcastStatus();
      return;
    }

    if (type === 'stop_and_clean') {
      const shutdownSim = Boolean(msg.shutdownSimulator);
      const result = await this.stopAllAndClean({ shutdownSimulator: shutdownSim });
      this.broadcastJson({ type: 'stop_clean_result', data: result });
      await this.broadcastStatus();
      return;
    }

    if (type === 'toggle_logs') {
      const enable = Boolean(msg.enable);
      if (enable) {
        await this.startLogStream(typeof msg.process === 'string' ? msg.process : undefined);
      } else {
        await this.stopLogStream();
      }
      await this.broadcastStatus();
      return;
    }

    if (this.callbacks.onUserTouch) {
      await this.callbacks.onUserTouch(msg);
    }
  }

  async ensureStreaming(): Promise<void> {
    if (this.manuallyStopped) return;
    if (this.isStreaming()) return;

    const device = this.activeDevice ?? (await this.callbacks.getActiveDevice());
    this.activeDevice = device;
    if (!device) {
      this.lastError = 'No booted iOS Simulator or connected iPhone found.';
      await this.broadcastStatus();
      return;
    }

    this.lastError = undefined;
    this.decoder.reset();

    // Physical iPhone with WDA MJPEG
    if (device.kind === 'physical' && this.wda.getStatus().connected) {
      this.engine = 'wda-mjpeg';
      this.startFallbackPoller(device);
      await this.broadcastStatus();
      return;
    }

    // Prefer `axe stream-video --format raw` (fast, single child process, up to 20fps)
    const hasAxe = await isAxeAvailable();
    if (hasAxe) {
      this.startAxeStream(device);
    } else {
      this.startFallbackPoller(device);
    }
    if (this.autoSyncClipboard && device.kind === 'simulator') {
      this.startClipboardSyncLoop();
    }
    await this.broadcastStatus();
  }

  private startAxeStream(device: DeviceInfo): void {
    const proc = spawnManaged(
      'axe',
      [
        'stream-video',
        '--udid', device.udid,
        '--format', 'raw',
        '--fps', '30',
        '--quality', '68',
        '--scale', '0.45',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    this.streamProc = proc;
    this.engine = 'axe-mjpeg';

    proc.stdout?.on('data', (chunk: Buffer) => {
      const frames = this.decoder.push(chunk);
      for (const frame of frames) {
        this.pushFrame(frame);
      }
    });

    let stderrBuf = '';
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-600);
    });

    proc.once('exit', (code) => {
      if (this.streamProc === proc) {
        this.streamProc = null;
        if (!this.manuallyStopped && code !== 0 && code !== null) {
          this.lastError = stderrBuf.trim() || `Stream exited with code ${code}`;
          // Fallback to simctl polling if clients are still watching
          if (this.mjpegClients.size > 0 || this.wsClients.size > 0) {
            this.startFallbackPoller(device);
          }
        }
        void this.broadcastStatus().catch(() => undefined);
      }
    });
  }

  private startFallbackPoller(device: DeviceInfo): void {
    if (this.fallbackTimer) return;
    this.engine = device.kind === 'physical' ? 'wda-mjpeg' : 'simctl-mjpeg';
    const intervalMs = 260;

    const tick = async () => {
      if (this.manuallyStopped || this.fallbackBusy) return;
      this.fallbackBusy = true;
      try {
        if (device.kind === 'physical' && this.wda.getStatus().connected) {
          const b64 = await this.wda.screenshotBase64();
          this.pushFrame(Buffer.from(b64, 'base64'));
        } else {
          const snap = await captureSimulatorScreenshot(device.udid, this.cache, {
            format: 'jpeg',
            bucket: 'temp',
            deviceName: device.name,
          });
          this.pushFrame(snap.buffer);
          // Immediately remove temp poll file so polling never bloats cache
          const fs = await import('node:fs/promises');
          await fs.rm(snap.filePath, { force: true }).catch(() => undefined);
        }
      } catch (err) {
        this.lastError = String(err);
      } finally {
        this.fallbackBusy = false;
      }
    };

    void tick();
    this.fallbackTimer = setInterval(() => {
      void tick();
    }, intervalMs);
    this.fallbackTimer.unref();
  }

  async getLatestFrameBase64(allowCaptureIfIdle = true): Promise<{
    base64: string;
    mimeType: string;
    ts: number;
    width?: number;
    height?: number;
  } | null> {
    if (this.manuallyStopped) return null;

    if (this.latestFrame && Date.now() - this.latestFrameTs < 2000) {
      return {
        base64: this.latestFrame.toString('base64'),
        mimeType: 'image/jpeg',
        ts: this.latestFrameTs,
      };
    }

    if (!allowCaptureIfIdle) return null;

    const device = this.activeDevice ?? (await this.callbacks.getActiveDevice());
    if (!device) return null;
    this.activeDevice = device;

    if (device.kind === 'physical' && this.wda.getStatus().connected) {
      const b64 = await this.wda.screenshotBase64();
      const buf = Buffer.from(b64, 'base64');
      this.pushFrame(buf);
      return { base64: b64, mimeType: 'image/png', ts: this.latestFrameTs };
    }

    const snap = await captureSimulatorScreenshot(device.udid, this.cache, {
      format: 'jpeg',
      bucket: 'temp',
      deviceName: device.name,
    });
    const fs = await import('node:fs/promises');
    await fs.rm(snap.filePath, { force: true }).catch(() => undefined);
    this.pushFrame(snap.buffer);
    return {
      base64: snap.buffer.toString('base64'),
      mimeType: 'image/jpeg',
      ts: this.latestFrameTs,
      width: snap.logicalWidth,
      height: snap.logicalHeight,
    };
  }

  private pushFrame(frame: Buffer): void {
    const now = Date.now();
    this.latestFrame = frame;
    this.latestFrameTs = now;

    // Fast static frame deduplication: skip transmitting unchanged screens (~98% idle bandwidth savings)
    const sig = fastFrameSignature(frame);
    if (sig === this.lastFrameSig && this.sentFrames > 0) {
      this.skippedStaticFrames += 1;
      this.savedBytes += frame.length;
      return;
    }
    this.lastFrameSig = sig;
    this.sentFrames += 1;
    this.avgFrameBytes =
      this.avgFrameBytes === 0 ? frame.length : this.avgFrameBytes * 0.85 + frame.length * 0.15;
    this.fpsWindowTimestamps.push(now);
    while (this.fpsWindowTimestamps.length > 0 && now - this.fpsWindowTimestamps[0] > 1000) {
      this.fpsWindowTimestamps.shift();
    }

    // Binary WebSocket fast-path with backpressure dropping (always latest frame, 0 queue lag!)
    for (const ws of this.wsClients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (ws.bufferedAmount > 128 * 1024) continue;
      this.safeWsSend(ws, frame, true);
    }

    // Legacy HTTP MJPEG fallback clients
    for (const res of this.mjpegClients) {
      if (res.writableEnded || res.destroyed) {
        this.mjpegClients.delete(res);
        continue;
      }
      this.writeMjpegFrame(res, frame);
    }
  }

  private writeMjpegFrame(res: http.ServerResponse, frame: Buffer): void {
    try {
      res.write(
        `--${MJPEG_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`,
      );
      res.write(frame);
      res.write('\r\n');
    } catch {
      this.mjpegClients.delete(res);
    }
  }

  broadcastAgentAction(event: AgentActionEvent): void {
    this.broadcastJson({ type: 'agent_action', data: event });
  }

  async broadcastStatus(): Promise<void> {
    if (this.wsClients.size === 0) return;
    const status = await this.getStatus();
    this.broadcastJson({ type: 'status', data: status });
  }

  private broadcastJson(payload: unknown): void {
    const raw = JSON.stringify(payload);
    for (const ws of this.wsClients) {
      this.safeWsSend(ws, raw, false);
    }
  }

  async startLogStream(processFilter?: string): Promise<void> {
    await this.stopLogStream();
    const device = this.activeDevice ?? (await this.callbacks.getActiveDevice());
    if (!device || device.kind !== 'simulator') return;

    const args = ['simctl', 'spawn', device.udid, 'log', 'stream', '--style', 'compact'];
    if (processFilter && processFilter.trim().length > 0) {
      args.push('--predicate', `process == "${processFilter.trim().replace(/"/g, '\\"')}"`);
    }

    const proc = spawnManaged('xcrun', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.logProc = proc;
    this.logBatchBuffer = [];

    const flushLogs = () => {
      if (this.logBatchBuffer.length === 0) return;
      const batch = this.logBatchBuffer.slice(-100);
      this.logBatchBuffer = [];
      this.broadcastJson({ type: 'log_batch', data: { lines: batch, ts: Date.now() } });
    };
    this.logBatchTimer = setInterval(flushLogs, 150);
    this.logBatchTimer.unref();

    let pending = '';
    proc.stdout?.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) {
          this.logBatchBuffer.push(line);
          if (this.logBatchBuffer.length > 200) {
            this.logBatchBuffer = this.logBatchBuffer.slice(-200);
          }
        }
      }
    });

    proc.once('exit', () => {
      if (this.logProc === proc) {
        this.logProc = null;
        if (this.logBatchTimer) {
          clearInterval(this.logBatchTimer);
          this.logBatchTimer = null;
        }
        flushLogs();
        void this.broadcastStatus().catch(() => undefined);
      }
    });
  }

  async stopLogStream(): Promise<boolean> {
    if (this.logBatchTimer) {
      clearInterval(this.logBatchTimer);
      this.logBatchTimer = null;
    }
    this.logBatchBuffer = [];
    if (!this.logProc) return false;
    const proc = this.logProc;
    this.logProc = null;
    await killProcessSafely(proc);
    return true;
  }

  async restartStream(): Promise<void> {
    await this.stopStreamingOnly();
    if (!this.manuallyStopped && (this.mjpegClients.size > 0 || this.wsClients.size > 0)) {
      await this.ensureStreaming();
    }
  }

  /**
   * Temporarily pause auto-sync during lossless Chinese paste-and-restore so we don't echo temp text to Mac.
   */
  pauseClipboardSync(durationMs = 1500): void {
    this.clipSyncPausedUntil = Math.max(this.clipSyncPausedUntil, Date.now() + durationMs);
  }

  async setAutoSyncClipboard(enabled: boolean): Promise<boolean> {
    this.autoSyncClipboard = enabled;
    if (enabled && !this.manuallyStopped && this.isStreaming() && this.activeDevice?.kind === 'simulator') {
      this.startClipboardSyncLoop();
    } else if (!enabled) {
      this.stopClipboardSyncLoop();
    }
    await this.broadcastStatus();
    return this.autoSyncClipboard;
  }

  private startClipboardSyncLoop(): void {
    if (this.clipSyncTimer || !this.autoSyncClipboard) return;
    this.lastMacClip = null;
    this.lastSimClip = null;

    const tick = async () => {
      if (this.clipSyncBusy || this.manuallyStopped || !this.autoSyncClipboard) return;
      if (Date.now() < this.clipSyncPausedUntil) return;
      const dev = this.activeDevice;
      if (!dev || dev.kind !== 'simulator') return;

      this.clipSyncBusy = true;
      try {
        const [macText, simText] = await Promise.all([
          readHostMacClipboard().catch(() => null),
          readSimulatorClipboard(dev.udid).catch(() => null),
        ]);
        if (macText === null || simText === null) return;

        // First observation: seed baseline without overwriting either side
        if (this.lastMacClip === null && this.lastSimClip === null) {
          this.lastMacClip = macText;
          this.lastSimClip = simText;
          return;
        }

        const macChanged = macText !== this.lastMacClip;
        const simChanged = simText !== this.lastSimClip;

        // Guard: ignore empty strings (e.g. when Mac copies an image/file, `pbpaste` returns "")
        if (macChanged && macText.length > 0 && macText !== simText) {
          await writeSimulatorClipboard(dev.udid, macText);
          this.lastMacClip = macText;
          this.lastSimClip = macText;
        } else if (simChanged && simText.length > 0 && simText !== macText) {
          await writeHostMacClipboard(simText);
          this.lastMacClip = simText;
          this.lastSimClip = simText;
        } else {
          this.lastMacClip = macText;
          this.lastSimClip = simText;
        }
      } catch {
        // non-fatal transient clipboard read error
      } finally {
        this.clipSyncBusy = false;
      }
    };

    void tick();
    this.clipSyncTimer = setInterval(() => {
      void tick();
    }, 1200);
    this.clipSyncTimer.unref();
  }

  private stopClipboardSyncLoop(): boolean {
    if (!this.clipSyncTimer) return false;
    clearInterval(this.clipSyncTimer);
    this.clipSyncTimer = null;
    this.lastMacClip = null;
    this.lastSimClip = null;
    return true;
  }

  async stopStreamingOnly(): Promise<string[]> {
    const stopped: string[] = [];
    const kills: Promise<void>[] = [];
    if (this.streamProc) {
      const p = this.streamProc;
      this.streamProc = null;
      stopped.push('axe:stream-video');
      kills.push(killProcessSafely(p, 400));
    }
    if (this.fallbackTimer) {
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
      stopped.push('simctl:mjpeg-poll');
    }
    if (this.stopClipboardSyncLoop()) {
      stopped.push('clipboard:auto-sync');
    }
    this.engine = 'none';
    this.decoder.reset();
    await Promise.all(kills);
    return stopped;
  }

  /**
   * One-click Stop & Clean Cache (parallelized for minimal latency):
   * - Stops all live stream, log stream, axe serve, auto-clipboard, and WDA tunnel processes in parallel
   * - Clears in-memory frame buffer & disconnects MJPEG responses immediately
   * - Wipes plugin cache directory
   * - Optionally shuts down ALL booted iOS Simulators (or a specific udid)
   */
  async stopAllAndClean(options?: { shutdownSimulator?: boolean; shutdownAll?: boolean; udid?: string }): Promise<StopCleanResult> {
    this.manuallyStopped = true;
    this.lastError = undefined;
    this.clearIdleTimer();

    // Immediately drop MJPEG clients and frame buffers so nothing streams while killing processes
    for (const res of this.mjpegClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.mjpegClients.clear();
    this.latestFrame = null;
    this.latestFrameTs = 0;
    this.lastFrameSig = '';
    this.sentFrames = 0;
    this.skippedStaticFrames = 0;
    this.savedBytes = 0;
    this.avgFrameBytes = 0;
    this.fpsWindowTimestamps = [];

    const targetUdid = options?.udid ?? this.activeDevice?.udid;

    // Run all teardown operations in parallel for snappy shutdown
    const [streamStopped, logStopped, axeStopped, wdaStopped, cleanStats, simRes] = await Promise.all([
      this.stopStreamingOnly(),
      this.stopLogStream(),
      axePool.closeAll(),
      this.wda.disconnect(),
      this.cache.cleanAll(),
      (async (): Promise<{ simShutdown: boolean; shutdownCount: number }> => {
        if (!options?.shutdownSimulator && !options?.shutdownAll) {
          return { simShutdown: false, shutdownCount: 0 };
        }
        try {
          if (options?.udid && !options?.shutdownAll) {
            const ok = await shutdownSimulator(options.udid);
            return { simShutdown: ok, shutdownCount: ok ? 1 : 0 };
          }
          const count = await shutdownAllSimulators();
          return { simShutdown: count > 0, shutdownCount: count };
        } catch (err) {
          this.lastError = String(err);
          return { simShutdown: false, shutdownCount: 0 };
        }
      })(),
    ]);

    const stoppedProcesses: string[] = [...streamStopped];
    if (logStopped) stoppedProcesses.push('simctl:log-stream');
    stoppedProcesses.push(...axeStopped, ...wdaStopped);
    if (simRes.simShutdown) {
      stoppedProcesses.push(`simulators(${simRes.shutdownCount})`);
      this.activeDevice = null;
    }

    const { freedBytes, deletedFiles } = cleanStats;
    const parts: string[] = [];
    if (simRes.shutdownCount > 0) {
      parts.push(`已关闭 ${simRes.shutdownCount} 台运行中的模拟器`);
    }
    parts.push(
      stoppedProcesses.length > 0
        ? `已停止 ${stoppedProcesses.length} 个后台进程`
        : '无运行中的后台进程',
    );
    parts.push(`已清理 ${deletedFiles} 个缓存文件 (${formatBytes(freedBytes)})`);

    await this.broadcastStatus();

    return {
      stoppedProcesses,
      freedBytes,
      deletedFiles,
      simulatorShutdown: simRes.simShutdown,
      udid: targetUdid,
      message: parts.join('；'),
    };
  }

  allowResume(): void {
    this.manuallyStopped = false;
    this.lastError = undefined;
  }

  private scheduleIdleCheck(): void {
    if (this.mjpegClients.size > 0 || this.wsClients.size > 0) return;
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      if (this.mjpegClients.size === 0 && this.wsClients.size === 0) {
        void this.stopStreamingOnly().catch(() => undefined);
        void this.stopLogStream().catch(() => undefined);
        void axePool.closeAll().catch(() => undefined);
      }
    }, 25_000);
    this.idleTimer.unref();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  async dispose(): Promise<void> {
    await this.stopAllAndClean({ shutdownSimulator: false });
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }
}
