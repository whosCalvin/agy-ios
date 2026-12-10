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

const TEXT_INPUT_TYPES = new Set(['TextField', 'SearchField', 'TextView', 'SecureTextField']);

function findFirstMatchInRawTree(
  roots: RawAxeNode[],
  predicate: (node: RawAxeNode) => boolean,
): { x: number; y: number; value?: string } | null {
  let result: { x: number; y: number; value?: string } | null = null;
  const walk = (n: RawAxeNode) => {
    if (!n || result) return;
    const fw = Number(n.frame?.width ?? 0);
    const fh = Number(n.frame?.height ?? 0);
    if (fw > 4 && fh > 4 && predicate(n)) {
      result = {
        x: Math.round(Number(n.frame?.x ?? 0) + fw / 2),
        y: Math.round(Number(n.frame?.y ?? 0) + fh / 2),
        value: cleanStr(n.AXValue),
      };
      return;
    }
    if (Array.isArray(n.children)) {
      for (const c of n.children) walk(c);
    }
  };
  for (const r of roots) walk(r);
  return result;
}

async function readSimClipboardRaw(udid: string): Promise<string> {
  const res = await runExec('xcrun', ['simctl', 'pbpaste', udid], { allowFailure: true, timeoutMs: 4_000 });
  return res.exitCode === 0 ? res.stdout : '';
}

async function writeSimClipboardRaw(udid: string, text: string): Promise<void> {
  await runExec('sh', ['-c', 'printf "%s" "$AGY_CLIP" | xcrun simctl pbcopy "$AGY_UDID"'], {
    env: { AGY_CLIP: text, AGY_UDID: udid },
    timeoutMs: 6_000,
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Universally paste text into the currently focused iOS Simulator input field:
 * 1) Writes text to simulator pasteboard
 * 2) Tries hardware Cmd+V first
 * 3) If iOS ignored hardware Cmd+V (common in software keyboard / Pinyin mode),
 *    taps the focused text field (or lastTapPoint) to summon the native iOS "粘贴"/"Paste" callout and taps it
 * 4) Handles iOS 16+ "允许粘贴"/"Allow Paste" prompt if shown
 * 5) Optionally restores the previous simulator clipboard contents so user's clipboard isn't polluted
 */
export async function axePasteText(
  udid: string,
  text: string,
  options?: { restoreClipboard?: boolean; focusPoint?: { x: number; y: number } | null },
): Promise<{ method: 'cmd-v' | 'callout-paste'; restoredClipboard: boolean }> {
  const restore = options?.restoreClipboard ?? false;
  const previousClip = restore ? await readSimClipboardRaw(udid) : '';

  // Snapshot focused field value before paste (if exposed by AX tree)
  const beforeTree = await describeUiRaw(udid).catch(() => [] as RawAxeNode[]);
  const textField = findFirstMatchInRawTree(beforeTree, (n) => {
    const t = cleanStr(n.type) ?? cleanStr(n.role)?.replace(/^AX/, '') ?? '';
    return TEXT_INPUT_TYPES.has(t);
  });
  const beforeVal = textField?.value ?? '';

  await writeSimClipboardRaw(udid, text);

  // Step 1: Try HID Cmd+V (modifier 227 = Left Cmd, key 25 = 'v')
  await runExec('axe', ['key-combo', '--modifiers', '227', '--key', '25', '--udid', udid], {
    allowFailure: true,
    timeoutMs: 8_000,
  });
  await sleep(220);

  let usedMethod: 'cmd-v' | 'callout-paste' = 'cmd-v';

  // Step 2: Verify whether text actually landed (or if iOS ignored Cmd+V in software-keyboard mode)
  const afterCmdVTree = await describeUiRaw(udid).catch(() => [] as RawAxeNode[]);
  const afterField = findFirstMatchInRawTree(afterCmdVTree, (n) => {
    const t = cleanStr(n.type) ?? cleanStr(n.role)?.replace(/^AX/, '') ?? '';
    return TEXT_INPUT_TYPES.has(t);
  });
  const sampleNeedle = text.slice(0, Math.min(text.length, 16));
  const landedViaCmdV = Boolean(
    afterField?.value &&
      afterField.value !== beforeVal &&
      afterField.value.includes(sampleNeedle),
  );

  // Also check if iOS popped up "允许粘贴" / "Allow Paste"
  const allowBtn = findFirstMatchInRawTree(
    afterCmdVTree,
    (n) => n.AXLabel === '允许粘贴' || n.AXLabel === 'Allow Paste',
  );
  if (allowBtn) {
    await axeTapPoint(udid, allowBtn.x, allowBtn.y);
    await sleep(200);
  } else if (!landedViaCmdV) {
    // Fallback: summon native iOS "粘贴"/"Paste" callout at the focused text field (or user's last tap point)
    const targetPt = afterField ?? textField ?? options?.focusPoint ?? null;
    if (targetPt) {
      const findPasteButton = async () => {
        const menuTree = await describeUiRaw(udid).catch(() => [] as RawAxeNode[]);
        return findFirstMatchInRawTree(
          menuTree,
          (n) => n.AXLabel === '粘贴' || n.AXLabel === 'Paste',
        );
      };

      // First tap focuses / places caret; if Paste callout isn't shown yet (common when field already has text),
      // tap the exact same caret point again to summon the iOS edit menu!
      await axeTapPoint(udid, targetPt.x, targetPt.y);
      await sleep(280);
      let pasteBtn = await findPasteButton();
      if (!pasteBtn) {
        await axeTapPoint(udid, targetPt.x, targetPt.y);
        await sleep(320);
        pasteBtn = await findPasteButton();
      }
      if (!pasteBtn) {
        // Final attempt: short hold at caret
        await axeTapPoint(udid, targetPt.x, targetPt.y, { holdSec: 0.55 });
        await sleep(320);
        pasteBtn = await findPasteButton();
      }

      if (pasteBtn) {
        await axeTapPoint(udid, pasteBtn.x, pasteBtn.y);
        usedMethod = 'callout-paste';
        await sleep(240);

        // Handle iOS 16+ "允许粘贴" / "Allow Paste" if triggered after tapping Paste
        const confirmTree = await describeUiRaw(udid).catch(() => [] as RawAxeNode[]);
        const confirmAllow = findFirstMatchInRawTree(
          confirmTree,
          (n) => n.AXLabel === '允许粘贴' || n.AXLabel === 'Allow Paste',
        );
        if (confirmAllow) {
          await axeTapPoint(udid, confirmAllow.x, confirmAllow.y);
          await sleep(180);
        }
      }
    }
  }

  let restoredClipboard = false;
  if (restore) {
    await sleep(140);
    await writeSimClipboardRaw(udid, previousClip).catch(() => undefined);
    restoredClipboard = true;
  }

  return { method: usedMethod, restoredClipboard };
}

export async function axeCopySelection(udid: string): Promise<void> {
  // HID Cmd+C (modifier 227 = Left Cmd, key 6 = 'c')
  await runExec('axe', ['key-combo', '--modifiers', '227', '--key', '6', '--udid', udid], {
    allowFailure: true,
    timeoutMs: 6_000,
  });
  await sleep(180);
}

export async function axeTypeText(
  udid: string,
  text: string,
  options?: { focusPoint?: { x: number; y: number } | null },
): Promise<void> {
  // Pure single-line ASCII uses fast native `axe type --layout us`
  const isSimpleAscii = /^[\x20-\x7E]+$/.test(text);
  if (isSimpleAscii && text.length <= 120) {
    await runExec('axe', ['type', text, '--layout', 'us', '--udid', udid], { timeoutMs: 15_000 });
    return;
  }

  // Chinese / Unicode / multiline text uses lossless clipboard paste + automatic restore
  await axePasteText(udid, text, {
    restoreClipboard: true,
    focusPoint: options?.focusPoint,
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
