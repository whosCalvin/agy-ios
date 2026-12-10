import type { ChildProcess } from 'node:child_process';
import type { WdaStatus } from '../types.js';
import { commandExists, killProcessSafely, spawnManaged } from '../utils/exec.js';

/**
 * P3 USB Physical iPhone Driver via iproxy + WebDriverAgent REST/MJPEG loopback tunnels.
 */
export class WdaDriver {
  private wdaProxy: ChildProcess | null = null;
  private mjpegProxy: ChildProcess | null = null;
  private status: WdaStatus = {
    connected: false,
    wdaPort: 8100,
    mjpegPort: 9100,
  };

  getStatus(): WdaStatus {
    return { ...this.status };
  }

  getActiveProcessNames(): string[] {
    const names: string[] = [];
    if (this.wdaProxy && this.wdaProxy.exitCode === null) names.push(`iproxy:wda(${this.status.wdaPort})`);
    if (this.mjpegProxy && this.mjpegProxy.exitCode === null) names.push(`iproxy:mjpeg(${this.status.mjpegPort})`);
    return names;
  }

  getMjpegUrl(): string | null {
    if (!this.status.connected) return null;
    return `http://127.0.0.1:${this.status.mjpegPort}`;
  }

  async connect(options: {
    udid: string;
    deviceName?: string;
    wdaPort?: number;
    mjpegPort?: number;
  }): Promise<WdaStatus> {
    await this.disconnect();

    const wdaPort = options.wdaPort ?? 8100;
    const mjpegPort = options.mjpegPort ?? 9100;

    const hasIproxy = await commandExists('iproxy');
    if (!hasIproxy) {
      this.status = {
        connected: false,
        udid: options.udid,
        deviceName: options.deviceName,
        wdaPort,
        mjpegPort,
        error: 'iproxy not found. Install via `brew install libimobiledevice`.',
      };
      return this.getStatus();
    }

    this.wdaProxy = spawnManaged('iproxy', [`${wdaPort}:8100`, '-u', options.udid], {
      stdio: 'ignore',
    });
    this.mjpegProxy = spawnManaged('iproxy', [`${mjpegPort}:9100`, '-u', options.udid], {
      stdio: 'ignore',
    });

    // Brief wait for loopback sockets to bind
    await new Promise((r) => setTimeout(r, 600));

    try {
      const healthRes = await fetch(`http://127.0.0.1:${wdaPort}/status`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!healthRes.ok) {
        throw new Error(`WDA /status returned HTTP ${healthRes.status}`);
      }
      const data = (await healthRes.json()) as { sessionId?: string };
      let sessionId = data.sessionId;
      if (!sessionId) {
        const sessRes = await fetch(`http://127.0.0.1:${wdaPort}/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ capabilities: {} }),
          signal: AbortSignal.timeout(5000),
        });
        if (sessRes.ok) {
          const sessJson = (await sessRes.json()) as { sessionId?: string; value?: { sessionId?: string } };
          sessionId = sessJson.sessionId ?? sessJson.value?.sessionId;
        }
      }

      this.status = {
        connected: true,
        udid: options.udid,
        deviceName: options.deviceName,
        wdaPort,
        mjpegPort,
        sessionId,
      };
      return this.getStatus();
    } catch (err) {
      await this.disconnect();
      this.status = {
        connected: false,
        udid: options.udid,
        deviceName: options.deviceName,
        wdaPort,
        mjpegPort,
        error: `Could not reach WebDriverAgent on 127.0.0.1:${wdaPort}. Ensure WebDriverAgentRunner is running on the USB iPhone. (${String(err)})`,
      };
      return this.getStatus();
    }
  }

  async disconnect(): Promise<string[]> {
    const stopped = this.getActiveProcessNames();
    await Promise.all([
      killProcessSafely(this.wdaProxy),
      killProcessSafely(this.mjpegProxy),
    ]);
    this.wdaProxy = null;
    this.mjpegProxy = null;
    this.status = {
      connected: false,
      wdaPort: this.status.wdaPort,
      mjpegPort: this.status.mjpegPort,
    };
    return stopped;
  }

  private async wdaFetch(pathname: string, method = 'GET', body?: unknown): Promise<unknown> {
    if (!this.status.connected) {
      throw new Error('WDA is not connected.');
    }
    const base = `http://127.0.0.1:${this.status.wdaPort}`;
    const res = await fetch(`${base}${pathname}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`WDA ${method} ${pathname} failed: HTTP ${res.status}`);
    }
    return res.json();
  }

  async tap(x: number, y: number): Promise<void> {
    const sid = this.status.sessionId;
    const prefix = sid ? `/session/${sid}` : '';
    await this.wdaFetch(`${prefix}/wda/tap/0`, 'POST', { x, y });
  }

  async swipe(x1: number, y1: number, x2: number, y2: number, duration = 0.35): Promise<void> {
    const sid = this.status.sessionId;
    const prefix = sid ? `/session/${sid}` : '';
    await this.wdaFetch(`${prefix}/wda/dragfromtoforduration`, 'POST', {
      fromX: x1,
      fromY: y1,
      toX: x2,
      toY: y2,
      duration,
    });
  }

  async type(text: string): Promise<void> {
    const sid = this.status.sessionId;
    const prefix = sid ? `/session/${sid}` : '';
    await this.wdaFetch(`${prefix}/wda/keys`, 'POST', { value: text.split('') });
  }

  async home(): Promise<void> {
    await this.wdaFetch('/wda/homescreen', 'POST', {});
  }

  async screenshotBase64(): Promise<string> {
    const data = (await this.wdaFetch('/screenshot', 'GET')) as { value?: string };
    if (!data.value) throw new Error('WDA screenshot returned empty data');
    return data.value;
  }
}
