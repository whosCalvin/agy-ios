import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type { CacheBreakdown, CacheStats } from './types.js';

export type CacheBucket = keyof CacheBreakdown;

const BUCKETS: CacheBucket[] = ['screenshots', 'ocr', 'logs', 'temp'];

export class CacheManager {
  public readonly cacheDir: string;

  constructor(dataDir?: string) {
    const baseDir = dataDir && dataDir.trim().length > 0
      ? dataDir
      : path.join(os.homedir(), '.cache', 'agy-ios');
    this.cacheDir = path.join(path.resolve(baseDir), 'cache');
  }

  async ensureDirs(): Promise<void> {
    await fs.mkdir(this.cacheDir, { recursive: true });
    await Promise.all(
      BUCKETS.map((bucket) => fs.mkdir(path.join(this.cacheDir, bucket), { recursive: true })),
    );
  }

  async createFilePath(bucket: CacheBucket, prefix: string, ext: string): Promise<string> {
    await this.ensureDirs();
    const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    const id = crypto.randomBytes(2).toString('hex');
    const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
    return path.join(this.cacheDir, bucket, `${safePrefix}_${stamp}_${id}${cleanExt}`);
  }

  async getStats(): Promise<CacheStats> {
    await this.ensureDirs();
    const breakdown: CacheBreakdown = {
      screenshots: 0,
      ocr: 0,
      logs: 0,
      temp: 0,
    };
    let totalBytes = 0;
    let fileCount = 0;

    for (const bucket of BUCKETS) {
      const dir = path.join(this.cacheDir, bucket);
      const bucketStats = await this.measureDir(dir);
      breakdown[bucket] = bucketStats.bytes;
      totalBytes += bucketStats.bytes;
      fileCount += bucketStats.files;
    }

    return {
      cacheDir: this.cacheDir,
      totalBytes,
      fileCount,
      breakdown,
    };
  }

  async cleanAll(): Promise<{ freedBytes: number; deletedFiles: number }> {
    const before = await this.getStats();
    for (const bucket of BUCKETS) {
      const dir = path.join(this.cacheDir, bucket);
      await fs.rm(dir, { recursive: true, force: true });
      await fs.mkdir(dir, { recursive: true });
    }
    return {
      freedBytes: before.totalBytes,
      deletedFiles: before.fileCount,
    };
  }

  /**
   * Prune oldest files in a bucket when count exceeds maxFiles to keep cache tidy during long sessions.
   */
  async pruneBucket(bucket: CacheBucket, maxFiles = 40): Promise<void> {
    const dir = path.join(this.cacheDir, bucket);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      return;
    }
    if (entries.length <= maxFiles) return;

    const stats = await Promise.all(
      entries.map(async (name) => {
        const full = path.join(dir, name);
        try {
          const st = await fs.stat(full);
          return { full, mtimeMs: st.mtimeMs, isFile: st.isFile() };
        } catch {
          return null;
        }
      }),
    );

    const files = stats
      .filter((s): s is { full: string; mtimeMs: number; isFile: boolean } => Boolean(s && s.isFile))
      .sort((a, b) => a.mtimeMs - b.mtimeMs);

    const toDelete = files.slice(0, Math.max(0, files.length - maxFiles));
    await Promise.all(toDelete.map((f) => fs.rm(f.full, { force: true })));
  }

  private async measureDir(dir: string): Promise<{ bytes: number; files: number }> {
    let bytes = 0;
    let files = 0;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return { bytes: 0, files: 0 };
    }

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const sub = await this.measureDir(full);
        bytes += sub.bytes;
        files += sub.files;
      } else if (entry.isFile()) {
        try {
          const st = await fs.stat(full);
          bytes += st.size;
          files += 1;
        } catch {
          // ignore race
        }
      }
    }
    return { bytes, files };
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
