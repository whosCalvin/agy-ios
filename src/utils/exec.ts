import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);

const EXTRA_PATHS = [
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
  path.join(os.homedir(), '.local/bin'),
  path.join(os.homedir(), 'development/flutter/bin'),
  path.join(os.homedir(), 'flutter/bin'),
  path.join(os.homedir(), 'fvm/default/bin'),
];

export function buildEnv(extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const existing = (process.env.PATH ?? '').split(':').filter(Boolean);
  const merged = Array.from(new Set([...EXTRA_PATHS, ...existing])).join(':');
  return {
    ...process.env,
    PATH: merged,
    ...extra,
  };
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export async function runExec(
  cmd: string,
  args: string[],
  options?: {
    cwd?: string;
    timeoutMs?: number;
    maxBuffer?: number;
    env?: Record<string, string | undefined>;
    allowFailure?: boolean;
  },
): Promise<ExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd: options?.cwd,
      timeout: options?.timeoutMs ?? 30_000,
      maxBuffer: options?.maxBuffer ?? 20 * 1024 * 1024,
      env: buildEnv(options?.env),
      encoding: 'utf8',
    });
    return { stdout: stdout ?? '', stderr: stderr ?? '', exitCode: 0 };
  } catch (err: unknown) {
    const e = err as {
      stdout?: string;
      stderr?: string;
      code?: number | string;
      message?: string;
    };
    const exitCode = typeof e.code === 'number' ? e.code : 1;
    const result: ExecResult = {
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? e.message ?? String(err),
      exitCode,
    };
    if (options?.allowFailure) {
      return result;
    }
    const detail = (result.stderr || result.stdout || e.message || 'Unknown error').trim();
    throw new Error(`${cmd} ${args.join(' ')} failed (code ${exitCode}): ${detail}`);
  }
}

export async function runExecBuffer(
  cmd: string,
  args: string[],
  options?: {
    cwd?: string;
    timeoutMs?: number;
    maxBuffer?: number;
    env?: Record<string, string | undefined>;
  },
): Promise<Buffer> {
  const { stdout } = await execFileAsync(cmd, args, {
    cwd: options?.cwd,
    timeout: options?.timeoutMs ?? 20_000,
    maxBuffer: options?.maxBuffer ?? 25 * 1024 * 1024,
    env: buildEnv(options?.env),
    encoding: 'buffer',
  });
  return stdout;
}

export function spawnManaged(
  cmd: string,
  args: string[],
  options?: SpawnOptions,
): ChildProcess {
  const child = spawn(cmd, args, {
    ...options,
    env: buildEnv(options?.env as Record<string, string | undefined> | undefined),
  });
  // Prevent unhandled EventEmitter 'error' or stdin EPIPE from ever crashing the MCP server process
  child.on('error', (err) => {
    process.stderr.write(`[agy-ios] child process error (${cmd}): ${err.message}\n`);
  });
  child.stdin?.on('error', () => {
    // Expected EPIPE when child exits while stdin write is in flight
  });
  return child;
}

export async function commandExists(cmd: string): Promise<boolean> {
  const res = await runExec('which', [cmd], { allowFailure: true, timeoutMs: 3000 });
  return res.exitCode === 0 && res.stdout.trim().length > 0;
}

export function killProcessSafely(child: ChildProcess | null | undefined, graceMs = 1500): Promise<void> {
  return new Promise((resolve) => {
    if (!child || child.killed || child.exitCode !== null) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch {
      finish();
      return;
    }
    const timer = setTimeout(() => {
      if (!settled) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish();
      }
    }, graceMs);
    timer.unref();
  });
}
