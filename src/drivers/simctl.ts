import fs from 'node:fs/promises';
import path from 'node:path';
import type { CacheManager } from '../cache.js';
import type { DeviceInfo } from '../types.js';
import { commandExists, runExec } from '../utils/exec.js';
import { inferLogicalSize, readImageDimensions } from '../utils/image-size.js';

interface SimctlDeviceRaw {
  udid: string;
  name: string;
  state: string;
  isAvailable?: boolean;
}

interface SimctlListJson {
  devices: Record<string, SimctlDeviceRaw[]>;
}

function parseRuntimeVersion(runtimeKey: string): { runtime: string; osVersion: string } {
  // e.g. com.apple.CoreSimulator.SimRuntime.iOS-27-2
  const short = runtimeKey.replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, '');
  const match = short.match(/^(iOS|iPadOS|watchOS|tvOS|visionOS)-(.+)$/);
  if (!match) return { runtime: short, osVersion: short };
  const osName = match[1];
  const ver = match[2].replace(/-/g, '.');
  return { runtime: `${osName} ${ver}`, osVersion: ver };
}

/**
 * Sort simulators intuitively: Booted first -> iPhone before iPad -> newer iOS -> newer/Pro model first.
 */
export function sortSimulators(devices: DeviceInfo[]): DeviceInfo[] {
  return [...devices].sort((a, b) => {
    const aBoot = a.state === 'Booted' ? 0 : 1;
    const bBoot = b.state === 'Booted' ? 0 : 1;
    if (aBoot !== bBoot) return aBoot - bBoot;

    const aPhone = a.name.toLowerCase().includes('iphone') ? 0 : 1;
    const bPhone = b.name.toLowerCase().includes('iphone') ? 0 : 1;
    if (aPhone !== bPhone) return aPhone - bPhone;

    if (a.osVersion !== b.osVersion) {
      return b.osVersion.localeCompare(a.osVersion, undefined, { numeric: true });
    }
    // Prefer higher model number / Pro models first (e.g. iPhone 18 Pro > iPhone 17 > iPhone SE)
    return b.name.localeCompare(a.name, undefined, { numeric: true });
  });
}

export async function listSimulators(): Promise<DeviceInfo[]> {
  const { stdout } = await runExec('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], {
    timeoutMs: 15_000,
  });
  const parsed = JSON.parse(stdout) as SimctlListJson;
  const devices: DeviceInfo[] = [];

  for (const [runtimeKey, list] of Object.entries(parsed.devices ?? {})) {
    if (!runtimeKey.includes('iOS') && !runtimeKey.includes('iPadOS')) continue;
    const { runtime, osVersion } = parseRuntimeVersion(runtimeKey);
    for (const dev of list) {
      if (dev.isAvailable === false) continue;
      devices.push({
        kind: 'simulator',
        udid: dev.udid,
        name: dev.name,
        state: dev.state,
        runtime,
        osVersion,
        logicalWidth: 393,
        logicalHeight: 852,
        scale: 3,
      });
    }
  }

  return sortSimulators(devices);
}

export interface RawDevicectlDevice {
  identifier?: string;
  visibilityClass?: string;
  hardwareProperties?: {
    udid?: string;
    marketingName?: string;
    deviceType?: string;
    reality?: string;
  };
  deviceProperties?: { name?: string; osVersionNumber?: string };
  connectionProperties?: { transportType?: string; tunnelState?: string };
}

/**
 * Pure filter for Xcode `devicectl list devices` entries.
 * Xcode 27+ includes simulated devices (`reality: "simulated"`, `transportType: "sameMachine"`)
 * and offline paired phones (`tunnelState: "unavailable" | "disconnected"`).
 * Only genuinely connected physical iPhones/iPads should appear here.
 */
export function filterConnectedPhysicalDevices(raw: RawDevicectlDevice[]): DeviceInfo[] {
  const out: DeviceInfo[] = [];
  for (const d of raw) {
    const udid = d.hardwareProperties?.udid ?? d.identifier;
    if (!udid) continue;

    // Exclude simulators reported by Xcode 27 devicectl
    const reality = (d.hardwareProperties?.reality ?? '').toLowerCase();
    const visibility = (d.visibilityClass ?? '').toLowerCase();
    const transport = (d.connectionProperties?.transportType ?? '').toLowerCase();
    if (reality && reality !== 'physical') continue;
    if (visibility === 'simulators' || transport === 'samemachine') continue;

    // Only iPhone / iPad
    const type = (d.hardwareProperties?.deviceType ?? '').toLowerCase();
    if (type && !type.includes('iphone') && !type.includes('ipad')) continue;

    // Only actively connected devices (not offline historical paired devices)
    const tunnelState = (d.connectionProperties?.tunnelState ?? '').toLowerCase();
    const isActivelyConnected =
      tunnelState === 'connected' ||
      tunnelState === 'available' ||
      (transport === 'wired' && tunnelState !== 'unavailable' && tunnelState !== 'disconnected');
    if (!isActivelyConnected) continue;

    const osVersion = d.deviceProperties?.osVersionNumber ?? '';
    out.push({
      kind: 'physical',
      udid,
      name: d.deviceProperties?.name ?? d.hardwareProperties?.marketingName ?? 'iPhone',
      state: 'Connected',
      runtime: osVersion ? `iOS ${osVersion} (USB)` : 'iOS (USB)',
      osVersion,
      logicalWidth: 393,
      logicalHeight: 852,
      scale: 3,
    });
  }
  return out;
}

export async function listPhysicalDevices(cache: CacheManager): Promise<DeviceInfo[]> {
  const tmpJson = await cache.createFilePath('temp', 'devicectl', '.json');
  try {
    const res = await runExec(
      'xcrun',
      ['devicectl', 'list', 'devices', '--json-output', tmpJson],
      { allowFailure: true, timeoutMs: 8_000 },
    );
    if (res.exitCode !== 0) return [];
    const content = await fs.readFile(tmpJson, 'utf8');
    const data = JSON.parse(content) as { result?: { devices?: RawDevicectlDevice[] } };
    return filterConnectedPhysicalDevices(data.result?.devices ?? []);
  } catch {
    return [];
  } finally {
    await fs.rm(tmpJson, { force: true }).catch(() => undefined);
  }
}

export async function bootSimulator(udid: string, openApp = false): Promise<void> {
  const res = await runExec('xcrun', ['simctl', 'boot', udid], { allowFailure: true, timeoutMs: 30_000 });
  if (res.exitCode !== 0 && !res.stderr.includes('Unable to boot device in current state: Booted')) {
    throw new Error(`Failed to boot simulator ${udid}: ${res.stderr}`);
  }
  await runExec('xcrun', ['simctl', 'bootstatus', udid, '-b'], { timeoutMs: 60_000 });
  if (openApp) {
    await runExec('open', ['-a', 'Simulator'], { allowFailure: true, timeoutMs: 5_000 });
  }
}

export async function shutdownSimulator(udid: string): Promise<boolean> {
  const res = await runExec('xcrun', ['simctl', 'shutdown', udid], { allowFailure: true, timeoutMs: 20_000 });
  if (res.exitCode === 0) return true;
  if (res.stderr.includes('Unable to shutdown device in current state: Shutdown')) {
    return true;
  }
  throw new Error(`Failed to shutdown simulator ${udid}: ${res.stderr}`);
}

export async function shutdownAllSimulators(): Promise<number> {
  const sims = await listSimulators().catch(() => []);
  const booted = sims.filter((s) => s.state === 'Booted');
  if (booted.length === 0) return 0;
  await runExec('xcrun', ['simctl', 'shutdown', 'all'], { allowFailure: true, timeoutMs: 25_000 });
  return booted.length;
}

export async function captureSimulatorScreenshot(
  udid: string,
  cache: CacheManager,
  options?: { format?: 'jpeg' | 'png'; bucket?: 'screenshots' | 'ocr' | 'temp'; deviceName?: string },
): Promise<{
  filePath: string;
  buffer: Buffer;
  pixelWidth: number;
  pixelHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  scale: number;
}> {
  const format = options?.format ?? 'jpeg';
  const bucket = options?.bucket ?? 'screenshots';
  const ext = format === 'png' ? '.png' : '.jpg';
  const filePath = await cache.createFilePath(bucket, `sim_${udid.slice(0, 8)}`, ext);

  await runExec('xcrun', ['simctl', 'io', udid, 'screenshot', `--type=${format}`, filePath], {
    timeoutMs: 15_000,
  });

  const buffer = await fs.readFile(filePath);
  const dims = readImageDimensions(buffer) ?? { width: 1179, height: 2556 };
  const logical = inferLogicalSize(dims.width, dims.height, options?.deviceName);

  void cache.pruneBucket(bucket, 50);

  return {
    filePath,
    buffer,
    pixelWidth: dims.width,
    pixelHeight: dims.height,
    logicalWidth: logical.logicalWidth,
    logicalHeight: logical.logicalHeight,
    scale: logical.scale,
  };
}

export interface EnvOptions {
  appearance?: 'dark' | 'light';
  contentSize?: string;
  openUrl?: string;
  push?: { bundleId: string; title?: string; body?: string; payload?: Record<string, unknown> };
  privacy?: { action: 'grant' | 'revoke' | 'reset'; service: string; bundleId?: string };
  statusBar?: 'clean' | 'clear';
  location?: { lat: number; lon: number } | 'clear';
}

export async function applySimulatorEnv(udid: string, cache: CacheManager, opts: EnvOptions): Promise<string[]> {
  const applied: string[] = [];

  if (opts.appearance) {
    await runExec('xcrun', ['simctl', 'ui', udid, 'appearance', opts.appearance]);
    applied.push(`appearance=${opts.appearance}`);
  }

  if (opts.contentSize) {
    await runExec('xcrun', ['simctl', 'ui', udid, 'content_size', opts.contentSize]);
    applied.push(`content_size=${opts.contentSize}`);
  }

  if (opts.openUrl) {
    await runExec('xcrun', ['simctl', 'openurl', udid, opts.openUrl]);
    applied.push(`openurl=${opts.openUrl}`);
  }

  if (opts.push) {
    const payload = opts.push.payload ?? {
      aps: {
        alert: {
          title: opts.push.title ?? 'AGY iOS Test',
          body: opts.push.body ?? 'Test push notification',
        },
        sound: 'default',
      },
    };
    const tmpPayload = await cache.createFilePath('temp', 'push', '.json');
    try {
      await fs.writeFile(tmpPayload, JSON.stringify(payload), 'utf8');
      await runExec('xcrun', ['simctl', 'push', udid, opts.push.bundleId, tmpPayload]);
      applied.push(`push=${opts.push.bundleId}`);
    } finally {
      await fs.rm(tmpPayload, { force: true }).catch(() => undefined);
    }
  }

  if (opts.privacy) {
    const args = ['simctl', 'privacy', udid, opts.privacy.action, opts.privacy.service];
    if (opts.privacy.bundleId) args.push(opts.privacy.bundleId);
    await runExec('xcrun', args);
    applied.push(`privacy=${opts.privacy.action}:${opts.privacy.service}`);
  }

  if (opts.statusBar === 'clean') {
    await runExec('xcrun', [
      'simctl', 'status_bar', udid, 'override',
      '--time', '9:41',
      '--batteryState', 'charged',
      '--batteryLevel', '100',
      '--wifiBars', '3',
      '--cellularBars', '4',
      '--dataNetwork', 'wifi',
    ]);
    applied.push('status_bar=9:41_clean');
  } else if (opts.statusBar === 'clear') {
    await runExec('xcrun', ['simctl', 'status_bar', udid, 'clear']);
    applied.push('status_bar=clear');
  }

  if (opts.location === 'clear') {
    await runExec('xcrun', ['simctl', 'location', udid, 'clear']);
    applied.push('location=clear');
  } else if (opts.location) {
    await runExec('xcrun', ['simctl', 'location', udid, 'set', `${opts.location.lat},${opts.location.lon}`]);
    applied.push(`location=${opts.location.lat},${opts.location.lon}`);
  }

  return applied;
}

export interface LogQueryOptions {
  lastSeconds?: number;
  process?: string;
  subsystem?: string;
  level?: 'default' | 'info' | 'debug' | 'error' | 'fault';
  contains?: string;
  maxLines?: number;
}

export async function querySimulatorLogs(udid: string, opts?: LogQueryOptions): Promise<string[]> {
  const lastSec = Math.min(Math.max(opts?.lastSeconds ?? 30, 1), 600);
  const predicates: string[] = [];
  if (opts?.process) {
    predicates.push(`process == "${opts.process.replace(/"/g, '\\"')}"`);
  }
  if (opts?.subsystem) {
    predicates.push(`subsystem == "${opts.subsystem.replace(/"/g, '\\"')}"`);
  }
  if (opts?.level === 'error') {
    predicates.push('messageType == error OR messageType == fault');
  } else if (opts?.level === 'fault') {
    predicates.push('messageType == fault');
  }

  const args = ['simctl', 'spawn', udid, 'log', 'show', '--last', `${lastSec}s`, '--style', 'compact'];
  if (opts?.level === 'info' || opts?.level === 'debug') {
    args.push('--info');
  }
  if (opts?.level === 'debug') {
    args.push('--debug');
  }
  if (predicates.length > 0) {
    args.push('--predicate', predicates.join(' AND '));
  }

  const res = await runExec('xcrun', args, { timeoutMs: 20_000, allowFailure: true });
  let lines = res.stdout.split('\n').filter((line) => line.trim().length > 0);
  if (opts?.contains) {
    const needle = opts.contains.toLowerCase();
    lines = lines.filter((line) => line.toLowerCase().includes(needle));
  }
  const maxLines = opts?.maxLines ?? 120;
  return lines.slice(-maxLines);
}

export interface AppStorageReport {
  bundleId: string;
  containerPath: string;
  userDefaults: Record<string, unknown> | null;
  directories: Array<{ name: string; files: number; bytes: number; sampleFiles: string[] }>;
}

async function scanDirSummary(dir: string): Promise<{ files: number; bytes: number; sampleFiles: string[] }> {
  let files = 0;
  let bytes = 0;
  const sampleFiles: string[] = [];
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile()) {
        const st = await fs.stat(full).catch(() => null);
        files += 1;
        bytes += st?.size ?? 0;
        if (sampleFiles.length < 15) sampleFiles.push(entry.name);
      } else if (entry.isDirectory()) {
        const sub = await scanDirSummary(full);
        files += sub.files;
        bytes += sub.bytes;
        if (sampleFiles.length < 15) sampleFiles.push(`${entry.name}/`);
      }
    }
  } catch {
    // directory may not exist
  }
  return { files, bytes, sampleFiles };
}

export async function inspectAppStorage(udid: string, bundleId: string): Promise<AppStorageReport> {
  const { stdout } = await runExec('xcrun', ['simctl', 'get_app_container', udid, bundleId, 'data'], {
    timeoutMs: 10_000,
  });
  const containerPath = stdout.trim();
  const plistPath = path.join(containerPath, 'Library', 'Preferences', `${bundleId}.plist`);
  let userDefaults: Record<string, unknown> | null = null;
  try {
    await fs.access(plistPath);
    const plRes = await runExec('plutil', ['-convert', 'json', '-o', '-', plistPath], {
      allowFailure: true,
      timeoutMs: 5_000,
    });
    if (plRes.exitCode === 0 && plRes.stdout.trim()) {
      userDefaults = JSON.parse(plRes.stdout) as Record<string, unknown>;
    }
  } catch {
    userDefaults = null;
  }

  const dirsToCheck = ['Documents', 'Library/Caches', 'Library/Application Support', 'tmp'];
  const directories = await Promise.all(
    dirsToCheck.map(async (name) => {
      const summary = await scanDirSummary(path.join(containerPath, name));
      return { name, ...summary };
    }),
  );

  return {
    bundleId,
    containerPath,
    userDefaults,
    directories,
  };
}

export interface InstalledAppInfo {
  bundleId: string;
  name: string;
  type: string;
  path?: string;
}

export async function listInstalledApps(udid: string, userOnly = true): Promise<InstalledAppInfo[]> {
  const { stdout } = await runExec('xcrun', ['simctl', 'listapps', udid], { timeoutMs: 15_000 });
  // simctl listapps outputs OpenStep plist; convert via plutil
  const pl = await runExec('plutil', ['-convert', 'json', '-o', '-', '-'], {
    allowFailure: true,
  });
  void pl;
  // Use python3/plutil via temp file or parse directly via plutil stdin? Node execFile doesn't pipe stdin easily; write small regex/tmp
  const tmpPlist = path.join('/tmp', `agy_listapps_${Date.now()}.plist`);
  try {
    await fs.writeFile(tmpPlist, stdout, 'utf8');
    const jsonRes = await runExec('plutil', ['-convert', 'json', '-o', '-', tmpPlist], {
      timeoutMs: 10_000,
    });
    const map = JSON.parse(jsonRes.stdout) as Record<
      string,
      { CFBundleIdentifier?: string; CFBundleDisplayName?: string; CFBundleName?: string; ApplicationType?: string; Path?: string }
    >;
    const apps: InstalledAppInfo[] = [];
    for (const [key, val] of Object.entries(map)) {
      const appType = val.ApplicationType ?? 'Unknown';
      if (userOnly && appType !== 'User') continue;
      apps.push({
        bundleId: val.CFBundleIdentifier ?? key,
        name: val.CFBundleDisplayName ?? val.CFBundleName ?? key,
        type: appType,
        path: val.Path,
      });
    }
    apps.sort((a, b) => a.name.localeCompare(b.name));
    return apps;
  } finally {
    await fs.rm(tmpPlist, { force: true }).catch(() => undefined);
  }
}

export async function launchApp(udid: string, bundleId: string, args: string[] = []): Promise<string> {
  const { stdout } = await runExec('xcrun', ['simctl', 'launch', udid, bundleId, ...args], {
    timeoutMs: 20_000,
  });
  return stdout.trim();
}

export async function terminateApp(udid: string, bundleId: string): Promise<void> {
  await runExec('xcrun', ['simctl', 'terminate', udid, bundleId], { allowFailure: true, timeoutMs: 10_000 });
}

export async function installApp(udid: string, appPath: string): Promise<void> {
  await runExec('xcrun', ['simctl', 'install', udid, appPath], { timeoutMs: 60_000 });
}

export async function uninstallApp(udid: string, bundleId: string): Promise<void> {
  await runExec('xcrun', ['simctl', 'uninstall', udid, bundleId], { timeoutMs: 30_000 });
}

export async function getSimulatorAppearance(udid: string): Promise<'dark' | 'light' | null> {
  const res = await runExec('xcrun', ['simctl', 'ui', udid, 'appearance'], {
    allowFailure: true,
    timeoutMs: 3_000,
  });
  const val = res.stdout.trim().toLowerCase();
  if (val === 'dark' || val === 'light') return val;
  return null;
}

export async function rotateSimulatorViaApp(direction: 'left' | 'right'): Promise<void> {
  // Ensure Simulator.app is running in background before issuing menu command
  const running = await runExec('pgrep', ['-x', 'Simulator'], { allowFailure: true, timeoutMs: 2_000 });
  if (running.exitCode !== 0) {
    await runExec('open', ['-g', '-a', 'Simulator'], { allowFailure: true, timeoutMs: 5_000 });
    await new Promise((r) => setTimeout(r, 1200));
  }

  const menuItem = direction === 'left' ? 'Rotate Left' : 'Rotate Right';
  const script = `
    tell application "System Events"
      if not (exists process "Simulator") then error "SIM_NOT_RUNNING"
      tell process "Simulator"
        click menu item "${menuItem}" of menu 1 of menu bar item "Device" of menu bar 1
      end tell
    end tell
  `;
  const res = await runExec('osascript', ['-e', script], { allowFailure: true, timeoutMs: 8_000 });
  if (res.exitCode !== 0) {
    const err = res.stderr || '';
    if (err.includes('1002') || err.includes('assistive') || err.includes('辅助') || err.includes('not allowed')) {
      throw new Error('旋转标准模拟器需要 macOS 辅助功能权限（系统设置 → 隐私与安全性 → 辅助功能），或直接在 Simulator 窗口按 ⌘← / ⌘→');
    }
    throw new Error(`无法旋转模拟器（请确认 Simulator.app 已打开并已授权辅助功能）`);
  }
}

export async function shakeSimulator(udid: string): Promise<void> {
  // Post UIKit shake notification first (works even headless without Simulator.app focus)
  const res = await runExec('xcrun', ['simctl', 'notify_post', udid, 'com.apple.UIKit.SimulatorShake'], {
    allowFailure: true,
    timeoutMs: 5_000,
  });
  if (res.exitCode === 0) return;

  const script = `
    tell application "Simulator" to activate
    tell application "System Events"
      tell process "Simulator"
        click menu item "Shake" of menu 1 of menu bar item "Device" of menu bar 1
      end tell
    end tell
  `;
  await runExec('osascript', ['-e', script], { timeoutMs: 8_000 });
}

export async function readSimulatorClipboard(udid: string): Promise<string> {
  const { stdout } = await runExec('xcrun', ['simctl', 'pbpaste', udid], { timeoutMs: 5_000 });
  return stdout;
}

export async function writeSimulatorClipboard(udid: string, text: string): Promise<void> {
  await runExec('sh', ['-c', 'printf "%s" "$AGY_CLIP" | xcrun simctl pbcopy "$AGY_UDID"'], {
    env: { AGY_CLIP: text, AGY_UDID: udid },
    timeoutMs: 6_000,
  });
}

export async function readHostMacClipboard(): Promise<string> {
  const { stdout } = await runExec('pbpaste', [], { timeoutMs: 5_000 });
  return stdout;
}

export async function writeHostMacClipboard(text: string): Promise<void> {
  await runExec('sh', ['-c', 'printf "%s" "$AGY_CLIP" | pbcopy'], {
    env: { AGY_CLIP: text },
    timeoutMs: 5_000,
  });
}

export async function buildAndRunProject(
  udid: string,
  projectDir: string,
  options?: { scheme?: string; bundleId?: string; flavor?: string },
): Promise<{ kind: 'flutter' | 'xcode'; summary: string; appPath?: string }> {
  const absDir = path.resolve(projectDir);
  const entries = await fs.readdir(absDir);

  // Auto-detect Flutter project
  if (entries.includes('pubspec.yaml')) {
    const hasFlutter = await commandExists('flutter');
    if (!hasFlutter) {
      throw new Error('Flutter project detected (pubspec.yaml), but `flutter` CLI was not found in PATH.');
    }
    const buildArgs = ['build', 'ios', '--simulator', '--debug'];
    if (options?.flavor) buildArgs.push('--flavor', options.flavor);
    await runExec('flutter', buildArgs, { cwd: absDir, timeoutMs: 300_000 });

    const appPath = path.join(absDir, 'build', 'ios', 'iphonesimulator', 'Runner.app');
    await installApp(udid, appPath);

    let bundleId = options?.bundleId;
    if (!bundleId) {
      const infoPlist = path.join(appPath, 'Info.plist');
      const res = await runExec('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', infoPlist], {
        allowFailure: true,
      });
      if (res.exitCode === 0) bundleId = res.stdout.trim();
    }
    if (bundleId) {
      await launchApp(udid, bundleId);
    }
    return {
      kind: 'flutter',
      appPath,
      summary: `Built Flutter iOS simulator app, installed to ${udid}${bundleId ? `, and launched ${bundleId}` : ''}.`,
    };
  }

  // Xcode project or workspace
  const workspace = entries.find((e) => e.endsWith('.xcworkspace'));
  const xcodeproj = entries.find((e) => e.endsWith('.xcodeproj'));
  if (!workspace && !xcodeproj) {
    throw new Error(`No pubspec.yaml, .xcworkspace, or .xcodeproj found in ${absDir}`);
  }

  const derivedData = path.join('/tmp', `agy_ios_dd_${path.basename(absDir)}`);
  const args = [
    workspace ? '-workspace' : '-project',
    path.join(absDir, workspace ?? xcodeproj!),
    '-destination',
    `id=${udid}`,
    '-derivedDataPath',
    derivedData,
    '-configuration',
    'Debug',
    'build',
  ];
  if (options?.scheme) {
    args.unshift('-scheme', options.scheme);
  }
  await runExec('xcodebuild', args, { cwd: absDir, timeoutMs: 300_000 });

  const productsDir = path.join(derivedData, 'Build', 'Products', 'Debug-iphonesimulator');
  const productEntries = await fs.readdir(productsDir).catch(() => []);
  const appBundle = productEntries.find((e) => e.endsWith('.app'));
  if (!appBundle) {
    return {
      kind: 'xcode',
      summary: `Xcode build succeeded in ${derivedData}, but no .app bundle was found under Debug-iphonesimulator.`,
    };
  }
  const appPath = path.join(productsDir, appBundle);
  await installApp(udid, appPath);

  let bundleId = options?.bundleId;
  if (!bundleId) {
    const infoPlist = path.join(appPath, 'Info.plist');
    const res = await runExec('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', infoPlist], {
      allowFailure: true,
    });
    if (res.exitCode === 0) bundleId = res.stdout.trim();
  }
  if (bundleId) {
    await launchApp(udid, bundleId);
  }
  return {
    kind: 'xcode',
    appPath,
    summary: `Built Xcode app (${appBundle}), installed to ${udid}${bundleId ? `, and launched ${bundleId}` : ''}.`,
  };
}
