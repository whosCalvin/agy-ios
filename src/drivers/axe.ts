import type { UiNode, UiRow, UiSnapshot } from '../types.js';
import { commandExists, runExec } from '../utils/exec.js';
import { axePool, shellQuoteArg } from './axe-session.js';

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

let cachedAxeAvailable: boolean | null = null;

export async function isAxeAvailable(): Promise<boolean> {
  if (cachedAxeAvailable === null) {
    cachedAxeAvailable = await commandExists('axe');
  }
  return cachedAxeAvailable;
}

export async function getDisplayInfo(udid: string): Promise<AxeDisplayInfo | null> {
  try {
    const res = await axePool.exec(udid, 'displays', 8_000);
    const data = res.data?.result as {
      activeScreen?: { width?: number; height?: number; scale?: number; orientation?: string };
    } | undefined;
    const screen = data?.activeScreen;
    if (screen?.width && screen?.height) {
      return {
        width: screen.width,
        height: screen.height,
        scale: screen.scale ?? 3,
        orientation: screen.orientation ?? 'portrait',
      };
    }
  } catch {
    // Fallback to one-shot CLI
  }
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
  try {
    const res = await axePool.exec(udid, 'describe-ui', 15_000);
    const result = res.data?.result as RawAxeNode | RawAxeNode[] | undefined;
    if (result) {
      return Array.isArray(result) ? result : [result];
    }
  } catch {
    // Fallback to one-shot CLI
  }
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
const ACTIONABLE_TYPES = new Set([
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
  'MenuItem',
  'PickerWheel',
]);

export function compressUiTree(
  udid: string,
  roots: RawAxeNode[],
  options?: { maxNodes?: number; includeDisabled?: boolean; interactiveOnly?: boolean; filter?: string },
): UiSnapshot {
  const maxNodes = options?.maxNodes ?? 160;
  const includeDisabled = options?.includeDisabled ?? true;
  const interactiveOnly = options?.interactiveOnly ?? false;
  const filterNeedle = options?.filter?.trim().toLowerCase() ?? '';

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

    const matchesFilter =
      !filterNeedle ||
      (label?.toLowerCase().includes(filterNeedle) ?? false) ||
      (identifier?.toLowerCase().includes(filterNeedle) ?? false) ||
      (title?.toLowerCase().includes(filterNeedle) ?? false) ||
      (value?.toLowerCase().includes(filterNeedle) ?? false) ||
      type.toLowerCase().includes(filterNeedle);

    if (
      collected.length < maxNodes &&
      isVisible &&
      (includeDisabled || enabled) &&
      type !== 'Application' &&
      matchesFilter &&
      (!interactiveOnly || ACTIONABLE_TYPES.has(type) || Boolean(identifier)) &&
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
  const parts = ['tap', '-x', String(Math.round(x)), '-y', String(Math.round(y))];
  if (options?.holdSec && options.holdSec > 0) {
    parts.push('--hold', String(options.holdSec));
  }
  if (options?.count && options.count === 2) {
    parts.push('--count', '2');
  }
  if (options?.touches && options.touches === 2) {
    parts.push('--touches', '2');
  }
  try {
    await axePool.exec(udid, parts.join(' '), 12_000);
    return;
  } catch {
    await runExec('axe', [...parts, '--udid', udid], { timeoutMs: 12_000 });
  }
}

export async function axeSwipe(
  udid: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  durationSec = 0.3,
): Promise<void> {
  const dur = String(Math.max(0.1, Math.min(durationSec, 5)));
  const parts = [
    'swipe',
    '--start-x', String(Math.round(x1)),
    '--start-y', String(Math.round(y1)),
    '--end-x', String(Math.round(x2)),
    '--end-y', String(Math.round(y2)),
    '--duration', dur,
  ];
  try {
    await axePool.exec(udid, parts.join(' '), 15_000);
    return;
  } catch {
    await runExec('axe', [...parts, '--udid', udid], { timeoutMs: 15_000 });
  }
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

  // Step 1: Try HID Cmd+V (modifier 227 = Left Cmd, key 25 = 'v') via resident axe serve
  await axePool.exec(udid, 'key-combo --modifiers 227 --key 25', 8_000).catch(() =>
    runExec('axe', ['key-combo', '--modifiers', '227', '--key', '25', '--udid', udid], {
      allowFailure: true,
      timeoutMs: 8_000,
    }),
  );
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
  // HID Cmd+C (modifier 227 = Left Cmd, key 6 = 'c') via resident axe serve
  await axePool.exec(udid, 'key-combo --modifiers 227 --key 6', 6_000).catch(() =>
    runExec('axe', ['key-combo', '--modifiers', '227', '--key', '6', '--udid', udid], {
      allowFailure: true,
      timeoutMs: 6_000,
    }),
  );
  await sleep(180);
}

export async function axeTypeText(
  udid: string,
  text: string,
  options?: { focusPoint?: { x: number; y: number } | null },
): Promise<void> {
  // Pure single-line ASCII uses fast resident `axe serve` type
  const isSimpleAscii = /^[\x20-\x7E]+$/.test(text);
  if (isSimpleAscii && text.length <= 120) {
    try {
      await axePool.exec(udid, `type ${shellQuoteArg(text)} --layout us`, 15_000);
      return;
    } catch {
      await runExec('axe', ['type', text, '--layout', 'us', '--udid', udid], { timeoutMs: 15_000 });
      return;
    }
  }

  // Chinese / Unicode / multiline text uses lossless clipboard paste + automatic restore
  await axePasteText(udid, text, {
    restoreClipboard: true,
    focusPoint: options?.focusPoint,
  });
}

export type HardwareButton = 'home' | 'lock' | 'siri' | 'side-button' | 'apple-pay' | 'enter' | 'delete';

export async function axePressButton(udid: string, button: HardwareButton): Promise<void> {
  const cmd =
    button === 'enter'
      ? 'key 40'
      : button === 'delete'
        ? 'key 42'
        : `button ${button}`;
  try {
    await axePool.exec(udid, cmd, 10_000);
    return;
  } catch {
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
}

const TYPE_SHORT: Record<string, string> = {
  Button: 'B',
  StaticText: 'T',
  TextField: 'TF',
  SecureTextField: 'STF',
  SearchField: 'SF',
  TextView: 'TV',
  Switch: 'SW',
  CheckBox: 'CB',
  Slider: 'SL',
  Link: 'L',
  Tab: 'TB',
  Cell: 'C',
  SegmentedControl: 'SG',
  Image: 'I',
  Group: 'G',
  MenuItem: 'M',
  PickerWheel: 'P',
  PageIndicator: 'PI',
};

function formatCompactNode(n: UiNode, verbose = false): string {
  const t = TYPE_SHORT[n.type] ?? n.type;
  const parts: string[] = [n.ref.slice(1), t];
  const primaryText = n.label ?? n.title;
  if (primaryText) parts.push(`"${primaryText.replace(/"/g, "'").slice(0, 48)}"`);
  if (n.identifier) parts.push(`#${n.identifier}`);
  if (n.value && n.value !== primaryText) parts.push(`=${n.value.slice(0, 32)}`);
  if (!n.enabled) parts.push('!');
  parts.push(`${Math.round(n.centerX)},${Math.round(n.centerY)}`);
  if (verbose) parts.push(`[${Math.round(n.width)}x${Math.round(n.height)}]`);
  return parts.join(' ');
}

/**
 * Ultra-compact token-efficient snapshot DSL (~5-8x smaller than verbose text/JSON).
 * Legend: B=Button T=Text TF=TextField SF=SearchField SW=Switch C=Cell I=Image L=Link TB=Tab
 */
export function formatSnapshotCompact(snapshot: UiSnapshot, verbose = false): string {
  const header = `S ${snapshot.logicalWidth}x${snapshot.logicalHeight} ${snapshot.nodeCount}/${snapshot.totalRawNodes}`;
  const lines = snapshot.nodes.map((n) => formatCompactNode(n, verbose));

  if (snapshot.ocrItems && snapshot.ocrItems.length > 0) {
    lines.push('OCR:');
    for (const item of snapshot.ocrItems) {
      lines.push(`"${item.text.slice(0, 48)}" ${Math.round(item.centerX)},${Math.round(item.centerY)}`);
    }
  }

  return [header, ...lines].join('\n');
}

function nodeSignatureKey(n: UiNode): string {
  if (n.identifier) return `id:${n.identifier}`;
  const bucketX = Math.round(n.centerX / 12);
  const bucketY = Math.round(n.centerY / 12);
  return `${n.type}:${n.label ?? n.title ?? ''}@${bucketX},${bucketY}`;
}

/**
 * Incremental structural diff between previous and current snapshots.
 * Emits only added (+), changed (~), and removed (-) nodes — often 10x-100x fewer tokens!
 */
export function formatSnapshotDiff(prev: UiSnapshot, next: UiSnapshot): string {
  const prevMap = new Map<string, UiNode>();
  for (const n of prev.nodes) prevMap.set(nodeSignatureKey(n), n);

  const nextMap = new Map<string, UiNode>();
  for (const n of next.nodes) nextMap.set(nodeSignatureKey(n), n);

  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];

  for (const [k, n] of nextMap.entries()) {
    const old = prevMap.get(k);
    if (!old) {
      added.push(`+ ${formatCompactNode(n)}`);
    } else if (
      old.value !== n.value ||
      old.enabled !== n.enabled ||
      old.label !== n.label ||
      Math.abs(old.centerX - n.centerX) > 6 ||
      Math.abs(old.centerY - n.centerY) > 6
    ) {
      changed.push(`~ ${formatCompactNode(n)}`);
    }
  }

  for (const [k, old] of prevMap.entries()) {
    if (!nextMap.has(k)) {
      const tag = old.label ?? old.identifier ?? old.title ?? old.type;
      removed.push(`- ${old.ref.slice(1)} "${tag.slice(0, 32)}"`);
    }
  }

  if (added.length === 0 && changed.length === 0 && removed.length === 0) {
    return `D ${next.logicalWidth}x${next.logicalHeight} =unchanged (${next.nodeCount} nodes)`;
  }

  // If diff is nearly the whole screen, full compact snapshot is cleaner
  if (added.length + changed.length + removed.length > next.nodes.length * 1.1 && next.nodes.length > 0) {
    return formatSnapshotCompact(next);
  }

  return [
    `D ${next.logicalWidth}x${next.logicalHeight} +${added.length} ~${changed.length} -${removed.length}`,
    ...added,
    ...changed,
    ...removed.slice(0, 20),
  ].join('\n');
}
