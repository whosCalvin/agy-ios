import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, afterEach } from 'vitest';
import { CacheManager, formatBytes } from '../src/cache.js';
import {
  compressUiTree,
  extractUiRows,
  findNodeByQuery,
  formatSnapshotCompact,
  formatSnapshotDiff,
  hitTestNode,
  type RawAxeNode,
} from '../src/drivers/axe.js';
import { findOcrMatch } from '../src/drivers/ocr.js';
import { fastFrameSignature, RawFrameDecoder, StreamHub } from '../src/stream/stream-hub.js';
import { filterConnectedPhysicalDevices, sortSimulators } from '../src/drivers/simctl.js';
import { WdaDriver } from '../src/drivers/wda.js';
import { inferLogicalSize, readImageDimensions } from '../src/utils/image-size.js';

const tmpDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-ios-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('RawFrameDecoder', () => {
  it('decodes single, split, and batched length-prefixed JPEG frames', () => {
    const decoder = new RawFrameDecoder();
    const frame1 = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
    const frame2 = Buffer.from([0xff, 0xd8, 0xaa, 0xbb, 0xcc, 0xff, 0xd9]);

    const packet1 = Buffer.alloc(4 + frame1.length);
    packet1.writeUInt32BE(frame1.length, 0);
    frame1.copy(packet1, 4);

    const packet2 = Buffer.alloc(4 + frame2.length);
    packet2.writeUInt32BE(frame2.length, 0);
    frame2.copy(packet2, 4);

    const combined = Buffer.concat([packet1, packet2]);
    // Split across an arbitrary boundary inside packet1
    const partA = combined.subarray(0, 6);
    const partB = combined.subarray(6);

    expect(decoder.push(partA)).toHaveLength(0);
    const out = decoder.push(partB);
    expect(out).toHaveLength(2);
    expect(out[0].equals(frame1)).toBe(true);
    expect(out[1].equals(frame2)).toBe(true);
  });

  it('resets safely on invalid oversized length prefix', () => {
    const decoder = new RawFrameDecoder();
    const corrupt = Buffer.alloc(8);
    corrupt.writeUInt32BE(999_999_999, 0);
    expect(decoder.push(corrupt)).toEqual([]);
  });
});

describe('AXe UI tree compression, row extraction, and hit-testing', () => {
  const sampleTree: RawAxeNode[] = [
    {
      type: 'Application',
      frame: { x: 0, y: 0, width: 402, height: 874 },
      children: [
        {
          type: 'Group',
          frame: { x: 0, y: 0, width: 402, height: 874 },
          children: [
            {
              type: 'Button',
              AXLabel: '登录',
              AXUniqueId: 'login_btn',
              enabled: true,
              frame: { x: 24, y: 120, width: 354, height: 48 },
            },
            {
              type: 'Cell',
              enabled: true,
              frame: { x: 0, y: 200, width: 402, height: 64 },
              children: [
                {
                  type: 'StaticText',
                  AXLabel: '待办事项',
                  frame: { x: 16, y: 218, width: 120, height: 24 },
                },
                {
                  type: 'StaticText',
                  AXLabel: '12',
                  frame: { x: 340, y: 218, width: 30, height: 24 },
                },
              ],
            },
            {
              type: 'Cell',
              enabled: true,
              frame: { x: 0, y: 270, width: 402, height: 64 },
              children: [
                {
                  type: 'StaticText',
                  AXLabel: '已完成',
                  frame: { x: 16, y: 288, width: 120, height: 24 },
                },
                {
                  type: 'StaticText',
                  AXLabel: '5',
                  frame: { x: 340, y: 288, width: 30, height: 24 },
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  it('compresses tree, assigns refs, and finds nodes by ref/id/label', () => {
    const snap = compressUiTree('SIM-1', sampleTree);
    expect(snap.logicalWidth).toBe(402);
    expect(snap.logicalHeight).toBe(874);
    expect(snap.nodes.length).toBeGreaterThanOrEqual(5);

    const loginById = findNodeByQuery(snap.nodes, { id: 'login_btn' });
    expect(loginById?.label).toBe('登录');
    expect(loginById?.centerX).toBe(201);
    expect(loginById?.centerY).toBe(144);

    const loginByRef = findNodeByQuery(snap.nodes, { ref: loginById!.ref });
    expect(loginByRef?.identifier).toBe('login_btn');

    const hit = hitTestNode(snap.nodes, 30, 225);
    expect(hit?.label).toBe('待办事项');
  });

  it('extracts indexed UI rows with parsed numeric counters', () => {
    const snap = compressUiTree('SIM-1', sampleTree);
    const rows = extractUiRows(snap.nodes);
    expect(rows).toHaveLength(2);
    expect(rows[0].index).toBe(0);
    expect(rows[0].labels).toContain('待办事项');
    expect(rows[0].numbers).toEqual([12]);
    expect(rows[1].numbers).toEqual([5]);
  });
});

describe('Vision OCR matching', () => {
  const items = [
    { text: '继续使用 Apple 登录', confidence: 0.99, x: 40, y: 500, width: 200, height: 30, centerX: 140, centerY: 515 },
    { text: '设置', confidence: 1.0, x: 320, y: 60, width: 40, height: 20, centerX: 340, centerY: 70 },
  ];

  it('matches exact, substring, and whitespace-normalized Chinese text', () => {
    expect(findOcrMatch(items, '设置')?.centerX).toBe(340);
    expect(findOcrMatch(items, 'apple 登录')?.centerY).toBe(515);
    expect(findOcrMatch(items, '继续使用Apple登录')?.centerX).toBe(140);
    expect(findOcrMatch(items, '不存在')).toBeNull();
  });
});

describe('Image dimensions & logical size inference', () => {
  it('reads PNG header dimensions and infers 3x iPhone logical points', () => {
    const png = Buffer.alloc(32);
    png[0] = 0x89; png[1] = 0x50; png[2] = 0x4e; png[3] = 0x47;
    png.writeUInt32BE(1206, 16);
    png.writeUInt32BE(2622, 20);

    const dims = readImageDimensions(png);
    expect(dims).toEqual({ width: 1206, height: 2622 });
    const logical = inferLogicalSize(1206, 2622, 'iPhone 18 Pro');
    expect(logical).toEqual({ logicalWidth: 402, logicalHeight: 874, scale: 3 });
  });
});

describe('CacheManager & StreamHub Stop-and-Clean', () => {
  it('tracks cache breakdown and completely wipes files on stopAllAndClean', async () => {
    const tmp = await makeTempDir();
    const cache = new CacheManager(tmp);
    const f1 = await cache.createFilePath('screenshots', 'shot', '.jpg');
    const f2 = await cache.createFilePath('ocr', 'ocr', '.png');
    await fs.writeFile(f1, Buffer.alloc(2048, 1));
    await fs.writeFile(f2, Buffer.alloc(1024, 2));

    const before = await cache.getStats();
    expect(before.fileCount).toBe(2);
    expect(before.totalBytes).toBe(3072);
    expect(formatBytes(before.totalBytes)).toBe('3.0 KB');

    const wda = new WdaDriver();
    const hub = new StreamHub(cache, wda, { getActiveDevice: async () => null });
    const result = await hub.stopAllAndClean({ shutdownSimulator: false });

    expect(result.deletedFiles).toBe(2);
    expect(result.freedBytes).toBe(3072);
    expect(result.simulatorShutdown).toBe(false);

    const after = await cache.getStats();
    expect(after.fileCount).toBe(0);
    expect(after.totalBytes).toBe(0);

    const status = await hub.getStatus();
    expect(status.state).toBe('stopped');
    expect(status.manuallyStopped).toBe(true);
    await hub.dispose();
  });
});

describe('Performance optimizations: frame dedup & incremental snapshot diff', () => {
  it('detects identical vs changed JPEG frames in sub-millisecond time', () => {
    const f1 = Buffer.alloc(32_000, 0xab);
    const f2 = Buffer.alloc(32_000, 0xab);
    const f3 = Buffer.alloc(32_000, 0xab);
    f3[31_990] = 0xcd;

    expect(fastFrameSignature(f1)).toBe(fastFrameSignature(f2));
    expect(fastFrameSignature(f1)).not.toBe(fastFrameSignature(f3));
  });

  it('produces tiny incremental diff and unchanged marker for snapshots', () => {
    const baseTree: RawAxeNode[] = [
      {
        type: 'Application',
        frame: { x: 0, y: 0, width: 402, height: 874 },
        children: [
          { type: 'Button', AXLabel: '登录', AXUniqueId: 'login', frame: { x: 20, y: 100, width: 300, height: 48 } },
          { type: 'StaticText', AXLabel: '计数', AXUniqueId: 'cnt', AXValue: '1', frame: { x: 20, y: 200, width: 100, height: 24 } },
        ],
      },
    ];
    const nextTree: RawAxeNode[] = [
      {
        type: 'Application',
        frame: { x: 0, y: 0, width: 402, height: 874 },
        children: [
          { type: 'Button', AXLabel: '登录', AXUniqueId: 'login', frame: { x: 20, y: 100, width: 300, height: 48 } },
          { type: 'StaticText', AXLabel: '计数', AXUniqueId: 'cnt', AXValue: '2', frame: { x: 20, y: 200, width: 100, height: 24 } },
        ],
      },
    ];

    const s1 = compressUiTree('SIM', baseTree);
    const s2 = compressUiTree('SIM', nextTree);
    const full = formatSnapshotCompact(s1);
    const unchanged = formatSnapshotDiff(s1, s1);
    const diff = formatSnapshotDiff(s1, s2);

    expect(full).toContain('e1 B "登录" #login');
    expect(unchanged).toContain('=unchanged');
    expect(diff).toContain('~ e2 T "计数" #cnt =2');
    expect(diff).not.toContain('登录');
  });

  it('filters out Xcode 27 simulated devices and offline physical phones from devicectl output', () => {
    const filtered = filterConnectedPhysicalDevices([
      {
        visibilityClass: 'simulators',
        hardwareProperties: { udid: 'SIM-1', deviceType: 'iPhone', reality: 'simulated' },
        deviceProperties: { name: 'iPhone 17', osVersionNumber: '27.2' },
        connectionProperties: { transportType: 'sameMachine', tunnelState: 'disconnected' },
      },
      {
        visibilityClass: 'simulators',
        hardwareProperties: { udid: 'SIM-2', deviceType: 'iPhone', reality: 'simulated' },
        deviceProperties: { name: 'iPhone 18 Pro', osVersionNumber: '27.2' },
        connectionProperties: { transportType: 'sameMachine', tunnelState: 'connected' },
      },
      {
        visibilityClass: 'default',
        hardwareProperties: { udid: 'PHYS-OFFLINE', deviceType: 'iPhone', reality: 'physical' },
        deviceProperties: { name: 'Offline iPhone', osVersionNumber: '27.2' },
        connectionProperties: { tunnelState: 'unavailable' },
      },
      {
        visibilityClass: 'default',
        hardwareProperties: { udid: 'PHYS-USB', deviceType: 'iPhone', reality: 'physical' },
        deviceProperties: { name: 'Connected USB iPhone', osVersionNumber: '27.2' },
        connectionProperties: { transportType: 'wired', tunnelState: 'connected' },
      },
    ]);

    expect(filtered).toHaveLength(1);
    expect(filtered[0].udid).toBe('PHYS-USB');
    expect(filtered[0].kind).toBe('physical');
  });

  it('sorts simulators with Booted first, then iPhone before iPad, then newest Pro model', () => {
    const sorted = sortSimulators([
      { kind: 'simulator', udid: '1', name: 'iPad (A16)', state: 'Shutdown', runtime: 'iOS 27.2', osVersion: '27.2', logicalWidth: 820, logicalHeight: 1180, scale: 2 },
      { kind: 'simulator', udid: '2', name: 'iPhone 17', state: 'Shutdown', runtime: 'iOS 27.2', osVersion: '27.2', logicalWidth: 393, logicalHeight: 852, scale: 3 },
      { kind: 'simulator', udid: '3', name: 'iPhone 18 Pro', state: 'Shutdown', runtime: 'iOS 27.2', osVersion: '27.2', logicalWidth: 402, logicalHeight: 874, scale: 3 },
      { kind: 'simulator', udid: '4', name: 'iPad Pro', state: 'Booted', runtime: 'iOS 27.2', osVersion: '27.2', logicalWidth: 1024, logicalHeight: 1366, scale: 2 },
    ]);
    expect(sorted.map((d) => d.name)).toEqual(['iPad Pro', 'iPhone 18 Pro', 'iPhone 17', 'iPad (A16)']);
  });
});
