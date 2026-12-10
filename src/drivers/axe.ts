import type { UiNode, UiRow, UiSnapshot } from '../types.js';
import { commandExists, runExec } from '../utils/exec.js';

export interface RawAxeNode {
  type?: string | null;
  role?: string | null;
  role_description?: string | null;
  AXLabel?: string | null;
  AXUniqueId?: string | null;
  AXValue?: string | number | boolean | null;
  title?: string | null;
  enabled?: boolean;
  frame?: { x?: number; y?: number; width?: number; height?: number } | null;
  children?: RawAxeNode[] | null;
}

export interface AxeDisplayInfo {
  width: number;
  height: number;
  scale: number;
  orientation: string;
}

const INTERACTIVE_TYPES = new Set([
  'Button',
  'TextField',
  'SecureTextField',
  'SearchField',
  'Switch',
  'CheckBox',
  'Slider',
  'Link',
  'Tab',
  'Cell',
  'SegmentedControl',
  'StaticText',
  'Image',
  'MenuItem',
  'PickerWheel',
  'PageIndicator',
]);

export async function isAxeAvailable(): Promise<boolean> {
  return commandExists('axe');
}

export async function getDisplayInfo(udid: string): Promise<AxeDisplayInfo | null> {
  const res = await runExec('axe', ['--output', 'json', 'displays', '--udid', udid], {
    allowFailure: true,
    timeoutMs: 8_000,
  });
  if (res.exitCode !== 0 || !res.stdout.trim()) return null;
  try {
    const parsed = JSON.parse(res.stdout) as {
      data?: {
        result?: {
          activeScreen?: { width?: number; height?: number; scale?: number; orientation?: string };
        };
      };
    };
    const screen = parsed.data?.result?.activeScreen;
    if (!screen?.width || !screen?.height) return null;
    return {
      width: screen.width,
      height: screen.height,
      scale: screen.scale ?? 3,
      orientation: screen.orientation ?? 'portrait',
    };
  } catch {
    return null;
  }
}

export async function describeUiRaw(udid: string): Promise<RawAxeNode[]> {
  const { stdout } = await runExec('axe', ['describe-ui', '--udid', udid], {
    timeoutMs: 15_000,
  });
  const parsed = JSON.parse(stdout) as RawAxeNode | RawAxeNode[];
  return Array.isArray(parsed) ? parsed : [parsed];
}

function cleanStr(val: unknown): string | undefined {
  if (val === null || val === undefined) return undefined;
  const s = String(val).trim();
  return s.length > 0 ? s : undefined;
}

/**
 * Compress raw AXe JSON tree into a token-efficient list of meaningful UI nodes
 * with short refs (@e1, @e2...) and logical center coordinates.
 */
export function compressUiTree(
  udid: string,
  roots: RawAxeNode[],
  options?: { maxNodes?: number; includeDisabled?: boolean },
): UiSnapshot {
  const maxNodes = options?.maxNodes ?? 200;
  const includeDisabled = options?.includeDisabled ?? true;

  let logicalWidth = 393;
  let logicalHeight = 852;
  if (roots[0]?.frame?.width && roots[0]?.frame?.height) {
    logicalWidth = Math.round(roots[0].frame.width);
    logicalHeight = Math.round(roots[0].frame.height);
  }

  let totalRawNodes = 0;
  const collected: UiNode[] = [];
  const seenKeys = new Set<string>();

  const walk = (node: RawAxeNode, depth: number) => {
    totalRawNodes += 1;
    const type = cleanStr(node.type) ?? cleanStr(node.role)?.replace(/^AX/, '') ?? 'Unknown';
    const label = cleanStr(node.AXLabel);
    const identifier = cleanStr(node.AXUniqueId);
    const title = cleanStr(node.title);
    const value = cleanStr(node.AXValue);
    const enabled = node.enabled !== false;

    const fx = Number(node.frame?.x ?? 0);
    const fy = Number(node.frame?.y ?? 0);
    const fw = Number(node.frame?.width ?? 0);
    const fh = Number(node.frame?.height ?? 0);

    const hasIdentity = Boolean(label || identifier || title || value);
    const isInteractive = INTERACTIVE_TYPES.has(type);
    const isVisible = fw >= 1 && fh >= 1 && fx + fw > 0 && fy + fh > 0 && fx < logicalWidth + 20 && fy < logicalHeight + 20;

    if (
      collected.length < maxNodes &&
      isVisible &&
      (includeDisabled || enabled) &&
      type !== 'Application' &&
      (hasIdentity || (isInteractive && type !== 'Image' && type !== 'StaticText'))
    ) {
      const rx = Math.round(fx * 10) / 10;
      const ry = Math.round(fy * 10) / 10;
      const rw = Math.round(fw * 10) / 10;
      const rh = Math.round(fh * 10) / 10;
      const dedupeKey = `${type}|${label ?? ''}|${identifier ?? ''}|${title ?? ''}|${Math.round(rx)}|${Math.round(ry)}|${Math.round(rw)}|${Math.round(rh)}`;

      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        collected.push({
          ref: `@e${collected.length + 1}`,
          type,
          ...(label ? { label } : {}),
          ...(identifier ? { identifier } : {}),
          ...(title && title !== label ? { title } : {}),
          ...(value && value !== label ? { value } : {}),
          enabled,
          x: rx,
          y: ry,
          width: rw,
          height: rh,
          centerX: Math.round((rx + rw / 2) * 10) / 10,
          centerY: Math.round((ry + rh / 2) * 10) / 10,
          depth,
        });
      }
    }

    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        walk(child, depth + 1);
      }
    }
  };

  for (const root of roots) {
    walk(root, 0);
  }

  return {
    udid,
    logicalWidth,
    logicalHeight,
    nodeCount: collected.length,
    totalRawNodes,
    nodes: collected,
  };
}

/**
 * Group accessibility nodes into list rows with parsed numeric counters (inspired by dsh-ios).
 */
export function extractUiRows(nodes: UiNode[], bandTolerancePt = 28): UiRow[] {
  // Prefer explicit Cell nodes if present, otherwise cluster labeled nodes by vertical bands
  const cells = nodes.filter((n) => n.type === 'Cell' && n.height >= 24 && n.height <= 300);

  if (cells.length >= 2) {
    const sortedCells = [...cells].sort((a, b) => a.y - b.y);
    return sortedCells.map((cell, idx) => {
      const inside = nodes.filter(
        (n) =>
          n.centerX >= cell.x - 2 &&
          n.centerX <= cell.x + cell.width + 2 &&
          n.centerY >= cell.y - 2 &&
          n.centerY <= cell.y + cell.height + 2,
      );
      const labels = Array.from(
        new Set(
          inside
            .flatMap((n) => [n.label, n.title, n.value])
            .filter((s): s is string => Boolean(s && s.trim().length > 0)),
        ),
      );
      const text = labels.join(' · ');
      const numbers = extractNumbers(text);
      return {
        index: idx,
        text,
        labels,
        numbers,
        refs: inside.map((n) => n.ref),
        x: cell.x,
        y: cell.y,
        width: cell.width,
        height: cell.height,
        centerX: cell.centerX,
        centerY: cell.centerY,
      };
    });
  }

  // Fallback: vertical band clustering for Flutter / SwiftUI lists where AXCell isn't emitted
  const textNodes = nodes
    .filter((n) => Boolean(n.label || n.title || n.value) && n.height < 180)
    .sort((a, b) => a.centerY - b.centerY || a.x - b.x);

  const bands: UiNode[][] = [];
  for (const node of textNodes) {
    const lastBand = bands[bands.length - 1];
    if (lastBand) {
      const avgY = lastBand.reduce((sum, item) => sum + item.centerY, 0) / lastBand.length;
      if (Math.abs(node.centerY - avgY) <= bandTolerancePt) {
        lastBand.push(node);
        continue;
      }
    }
    bands.push([node]);
  }

  return bands.map((band, idx) => {
    const minX = Math.min(...band.map((n) => n.x));
    const minY = Math.min(...band.map((n) => n.y));
    const maxX = Math.max(...band.map((n) => n.x + n.width));
    const maxY = Math.max(...band.map((n) => n.y + n.height));
    const labels = Array.from(
      new Set(
        band
          .flatMap((n) => [n.label, n.title, n.value])
          .filter((s): s is string => Boolean(s && s.trim().length > 0)),
      ),
    );
    const text = labels.join(' · ');
    return {
      index: idx,
      text,
      labels,
      numbers: extractNumbers(text),
      refs: band.map((n) => n.ref),
      x: Math.round(minX * 10) / 10,
      y: Math.round(minY * 10) / 10,
      width: Math.round((maxX - minX) * 10) / 10,
      height: Math.round((maxY - minY) * 10) / 10,
      centerX: Math.round(((minX + maxX) / 2) * 10) / 10,
      centerY: Math.round(((minY + maxY) / 2) * 10) / 10,
    };
  });
}

function extractNumbers(text: string): number[] {
  const matches = text.match(/-?\d+(?:\.\d+)?/g);
  if (!matches) return [];
  return matches.map((m) => Number(m)).filter((n) => Number.isFinite(n));
}

export function findNodeByQuery(
  nodes: UiNode[],
  query: { ref?: string; id?: string; label?: string; matchIndex?: number },
): UiNode | null {
  const idx = Math.max(0, query.matchIndex ?? 0);

  if (query.ref) {
    const normalized = query.ref.startsWith('@') ? query.ref : `@${query.ref}`;
    return nodes.find((n) => n.ref.toLowerCase() === normalized.toLowerCase()) ?? null;
  }

  if (query.id) {
    const needle = query.id.toLowerCase();
    const exact = nodes.filter((n) => (n.identifier ?? '').toLowerCase() === needle);
    if (exact[idx]) return exact[idx];
    const partial = nodes.filter((n) => (n.identifier ?? '').toLowerCase().includes(needle));
    return partial[idx] ?? null;
  }

  if (query.label) {
    const needle = query.label.toLowerCase();
    const exact = nodes.filter(
      (n) => (n.label ?? '').toLowerCase() === needle || (n.title ?? '').toLowerCase() === needle,
    );
    if (exact[idx]) return exact[idx];
    const partial = nodes.filter(
      (n) =>
        (n.label ?? '').toLowerCase().includes(needle) ||
        (n.title ?? '').toLowerCase().includes(needle) ||
        (n.value ?? '').toLowerCase().includes(needle),
    );
    return partial[idx] ?? null;
  }

  return null;
}

/**
 * Hit-test the smallest UI node covering logical point (x, y) — used by Side Pane Inspect/Pick mode.
 */
export function hitTestNode(nodes: UiNode[], x: number, y: number): UiNode | null {
  const hits = nodes.filter(
    (n) => x >= n.x && x <= n.x + n.width && y >= n.y && y <= n.y + n.height,
  );
  if (hits.length === 0) return null;
  hits.sort((a, b) => a.width * a.height - b.width * b.height);
  return hits[0];
}

export async function axeTapPoint(
  udid: string,
  x: number,
  y: number,
  options?: { holdSec?: number; count?: 1 | 2; touches?: 1 | 2 },
): Promise<void> {
  const args = ['tap', '-x', String(Math.round(x)), '-y', String(Math.round(y)), '--udid', udid];
  if (options?.holdSec && options.holdSec > 0) {
    args.push('--hold', String(options.holdSec));
  }
  if (options?.count && options.count === 2) {
    args.push('--count', '2');
  }
  if (options?.touches && options.touches === 2) {
    args.push('--touches', '2');
  }
  await runExec('axe', args, { timeoutMs: 12_000 });
}

export async function axeSwipe(
  udid: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  durationSec = 0.35,
): Promise<void> {
  await runExec(
    'axe',
    [
      'swipe',
      '--start-x', String(Math.round(x1)),
      '--start-y', String(Math.round(y1)),
      '--end-x', String(Math.round(x2)),
      '--end-y', String(Math.round(y2)),
      '--duration', String(Math.max(0.1, Math.min(durationSec, 5))),
      '--udid', udid,
    ],
    { timeoutMs: 15_000 },
  );
}

export async function axeTypeText(udid: string, text: string): Promise<void> {
  // For ASCII/standard keyboard layouts, `axe type` works directly.
  // For non-ASCII (e.g. Chinese), fallback to simulator clipboard + paste.
  const isAscii = /^[\x20-\x7E\r\n\t]+$/.test(text);
  if (isAscii) {
    await runExec('axe', ['type', text, '--layout', 'us', '--udid', udid], { timeoutMs: 15_000 });
    return;
  }

  // Copy Unicode text via `xcrun simctl pbcopy` and paste with Cmd+V
  await runExec('sh', ['-c', 'printf "%s" "$AGY_CLIP" | xcrun simctl pbcopy "$AGY_UDID"'], {
    env: { AGY_CLIP: text, AGY_UDID: udid },
    timeoutMs: 10_000,
  });
  // HID keycode 25 = 'v', modifier 227 = Left Command (GUI)
  await runExec('axe', ['key-combo', '--modifiers', '227', '--key', '25', '--udid', udid], {
    allowFailure: true,
    timeoutMs: 10_000,
  });
}

export type HardwareButton = 'home' | 'lock' | 'siri' | 'side-button' | 'apple-pay' | 'enter' | 'delete';

export async function axePressButton(udid: string, button: HardwareButton): Promise<void> {
  if (button === 'enter') {
    await runExec('axe', ['key', '40', '--udid', udid], { timeoutMs: 8_000 });
    return;
  }
  if (button === 'delete') {
    await runExec('axe', ['key', '42', '--udid', udid], { timeoutMs: 8_000 });
    return;
  }
  await runExec('axe', ['button', button, '--udid', udid], { timeoutMs: 10_000 });
}

export function formatSnapshotCompact(snapshot: UiSnapshot): string {
  const header = `UI Snapshot (${snapshot.udid}) — ${snapshot.logicalWidth}x${snapshot.logicalHeight}pt · ${snapshot.nodeCount}/${snapshot.totalRawNodes} nodes`;
  const lines = snapshot.nodes.map((n) => {
    const parts: string[] = [n.ref, n.type];
    if (n.label) parts.push(`label="${n.label}"`);
    if (n.identifier) parts.push(`id="${n.identifier}"`);
    if (n.title) parts.push(`title="${n.title}"`);
    if (n.value) parts.push(`val="${n.value}"`);
    if (!n.enabled) parts.push('[disabled]');
    parts.push(`@(${Math.round(n.centerX)},${Math.round(n.centerY)}) [${Math.round(n.width)}x${Math.round(n.height)}]`);
    return parts.join(' ');
  });

  if (snapshot.ocrItems && snapshot.ocrItems.length > 0) {
    lines.push('--- Vision OCR Fallback ---');
    for (const item of snapshot.ocrItems) {
      lines.push(`OCR "${item.text}" (${Math.round(item.confidence * 100)}%) @(${Math.round(item.centerX)},${Math.round(item.centerY)})`);
    }
  }

  return [header, ...lines].join('\n');
}
