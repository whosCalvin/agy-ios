import type { ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import { killProcessSafely, spawnManaged } from '../utils/exec.js';

export interface AxeServeResponse {
  command?: string;
  data?: {
    result?: unknown;
    messages?: string[];
  };
  didError?: boolean;
  error?: { message?: string } | string;
}

interface PendingCommand {
  line: string;
  resolve: (res: AxeServeResponse) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Persistent `axe serve --udid <udid>` resident process.
 * Eliminates per-command process startup & CoreSimulator lookup overhead.
 */
class AxeServeSession {
  private proc: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private readyPromise: Promise<void> | null = null;
  private queue: PendingCommand[] = [];
  private inFlight: PendingCommand | null = null;
  private closed = false;

  constructor(public readonly udid: string) {}

  isAlive(): boolean {
    return Boolean(this.proc && this.proc.exitCode === null && !this.closed);
  }

  private ensureStarted(): Promise<void> {
    if (this.readyPromise && this.isAlive()) {
      return this.readyPromise;
    }

    this.closed = false;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      const proc = spawnManaged('axe', ['serve', '--udid', this.udid], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = proc;

      let readySettled = false;
      const readyTimer = setTimeout(() => {
        if (!readySettled) {
          readySettled = true;
          reject(new Error(`axe serve startup timed out for ${this.udid}`));
          void this.close();
        }
      }, 10_000);
      readyTimer.unref();

      const rl = readline.createInterface({ input: proc.stdout! });
      this.rl = rl;

      let stderrTail = '';
      proc.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-600);
      });

      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;

        let parsed: AxeServeResponse;
        try {
          parsed = JSON.parse(trimmed) as AxeServeResponse;
        } catch {
          return;
        }

        if (!readySettled && parsed.command === 'serve') {
          readySettled = true;
          clearTimeout(readyTimer);
          resolve();
          this.pump();
          return;
        }

        const current = this.inFlight;
        if (current) {
          this.inFlight = null;
          clearTimeout(current.timer);
          if (parsed.didError) {
            const msg =
              typeof parsed.error === 'string'
                ? parsed.error
                : parsed.error?.message ||
                  parsed.data?.messages?.join(' ') ||
                  `axe serve command failed: ${current.line}`;
            current.reject(new Error(msg));
          } else {
            current.resolve(parsed);
          }
          this.pump();
        }
      });

      proc.once('error', (err) => {
        clearTimeout(readyTimer);
        if (!readySettled) {
          readySettled = true;
          reject(new Error(`axe serve spawn failed: ${err.message}`));
        }
        this.failAll(err);
      });

      proc.once('exit', (code) => {
        clearTimeout(readyTimer);
        if (!readySettled) {
          readySettled = true;
          reject(new Error(`axe serve exited early (code ${code}): ${stderrTail.trim()}`));
        }
        this.failAll(new Error(`axe serve exited (code ${code})`));
        if (this.proc === proc) {
          this.proc = null;
          this.rl?.close();
          this.rl = null;
          this.readyPromise = null;
        }
      });
    });

    return this.readyPromise;
  }

  async exec(commandLine: string, timeoutMs = 15_000): Promise<AxeServeResponse> {
    await this.ensureStarted();
    return new Promise<AxeServeResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.inFlight?.line === commandLine) {
          this.inFlight = null;
          reject(new Error(`axe serve command timed out (${timeoutMs}ms): ${commandLine}`));
          // Restart session cleanly if a command wedged stdin/stdout
          void this.close();
        }
      }, timeoutMs);
      timer.unref();

      this.queue.push({ line: commandLine, resolve, reject, timer });
      this.pump();
    });
  }

  private pump(): void {
    if (this.inFlight || this.queue.length === 0 || !this.proc?.stdin?.writable) {
      return;
    }
    const next = this.queue.shift()!;
    this.inFlight = next;
    try {
      this.proc.stdin.write(next.line + '\n');
    } catch (err) {
      this.inFlight = null;
      clearTimeout(next.timer);
      next.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private failAll(err: Error): void {
    if (this.inFlight) {
      clearTimeout(this.inFlight.timer);
      this.inFlight.reject(err);
      this.inFlight = null;
    }
    while (this.queue.length > 0) {
      const item = this.queue.shift()!;
      clearTimeout(item.timer);
      item.reject(err);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.failAll(new Error('axe serve session closed'));
    const proc = this.proc;
    this.proc = null;
    this.readyPromise = null;
    this.rl?.close();
    this.rl = null;
    if (proc) {
      try {
        proc.stdin?.end();
      } catch {
        // ignore
      }
      await killProcessSafely(proc, 800);
    }
  }
}

/**
 * Pool of resident `axe serve` sessions keyed by simulator UDID.
 */
class AxeSessionPool {
  private sessions = new Map<string, AxeServeSession>();

  async exec(udid: string, commandLine: string, timeoutMs = 15_000): Promise<AxeServeResponse> {
    let session = this.sessions.get(udid);
    if (!session) {
      session = new AxeServeSession(udid);
      this.sessions.set(udid, session);
    }
    return session.exec(commandLine, timeoutMs);
  }

  getActiveNames(): string[] {
    const names: string[] = [];
    for (const [udid, sess] of this.sessions.entries()) {
      if (sess.isAlive()) {
        names.push(`axe:serve(${udid.slice(0, 8)})`);
      }
    }
    return names;
  }

  async closeDevice(udid: string): Promise<void> {
    const sess = this.sessions.get(udid);
    if (sess) {
      this.sessions.delete(udid);
      await sess.close();
    }
  }

  async closeAll(): Promise<string[]> {
    const stopped = this.getActiveNames();
    const all = Array.from(this.sessions.values());
    this.sessions.clear();
    await Promise.all(all.map((s) => s.close()));
    return stopped;
  }
}

export const axePool = new AxeSessionPool();

export function shellQuoteArg(arg: string): string {
  if (/^[a-zA-Z0-9_./:@,-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, "'\\''")}'`;
}
