import fs from 'node:fs/promises';
import path from 'node:path';
import type { OcrItem, OcrResponse } from '../types.js';
import { runExec } from '../utils/exec.js';

export function resolveVisionOcrBinary(pluginRoot: string): string {
  return path.join(pluginRoot, 'bin', 'vision-ocr');
}

export async function runVisionOcr(
  pluginRoot: string,
  imagePath: string,
  logicalWidth?: number,
  logicalHeight?: number,
): Promise<OcrResponse> {
  const binPath = resolveVisionOcrBinary(pluginRoot);
  try {
    await fs.access(binPath);
  } catch {
    throw new Error(`vision-ocr binary not found at ${binPath}. Run \`npm run build:swift\` first.`);
  }

  const args = [imagePath];
  if (logicalWidth && logicalHeight) {
    args.push(String(logicalWidth), String(logicalHeight));
  }

  const { stdout } = await runExec(binPath, args, { timeoutMs: 15_000 });
  return JSON.parse(stdout) as OcrResponse;
}

export function findOcrMatch(
  items: OcrItem[],
  query: string,
  matchIndex = 0,
): OcrItem | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const idx = Math.max(0, matchIndex);

  // 1. Exact match
  const exact = items.filter((item) => item.text.trim().toLowerCase() === needle);
  if (exact[idx]) return exact[idx];

  // 2. Substring match
  const partial = items.filter((item) => item.text.toLowerCase().includes(needle));
  if (partial[idx]) return partial[idx];

  // 3. Space-normalized match (handy for Chinese OCR occasional spacing)
  const compactNeedle = needle.replace(/\s+/g, '');
  const compact = items.filter((item) => item.text.toLowerCase().replace(/\s+/g, '').includes(compactNeedle));
  return compact[idx] ?? null;
}
