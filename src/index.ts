#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CacheManager, formatBytes } from './cache.js';
import { IosController } from './controller.js';
import type { HardwareButton } from './drivers/axe.js';

const APP_URI = 'ui://agy-ios/pane.html';

const PANE_META = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'iOS Simulator' },
      { type: 'global', title: 'iOS Simulator' },
    ],
  },
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

function parseCliArgs(argv: string[]): { dataDir?: string; pluginRoot?: string } {
  let dataDir = process.env.AGY_IOS_DATA_DIR;
  let pluginRoot = process.env.AGY_IOS_PLUGIN_ROOT;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--plugin-root' && argv[i + 1]) {
      pluginRoot = argv[++i];
    } else if (arg.startsWith('--plugin-root=')) {
      pluginRoot = arg.slice('--plugin-root='.length);
    }
  }

  if (!pluginRoot) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    pluginRoot = path.resolve(here, '..', '..');
  }
  return { dataDir, pluginRoot };
}

async function readAppHtml(pluginRoot: string): Promise<string> {
  const overridePath = process.env.AGY_IOS_APP_HTML;
  const htmlPath = overridePath || path.join(pluginRoot, 'dist', 'ui', 'index.html');
  try {
    return await fs.readFile(htmlPath, 'utf8');
  } catch {
    return `<!doctype html><html><body style="font-family:system-ui;padding:24px;color:#e2e8f0;background:#0f172a">
      <h3>AGY iOS Side Pane UI not built</h3>
      <p>Run <code>npm run build:ui</code> inside <code>${pluginRoot}</code> and reopen this pane.</p>
    </body></html>`;
  }
}

function asText(text: string, structuredContent?: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text }],
    ...(structuredContent ? { structuredContent } : {}),
  };
}

function asError(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: `Error: ${msg}` }],
  };
}

async function main() {
  const { dataDir, pluginRoot } = parseCliArgs(process.argv.slice(2));
  const cache = new CacheManager(dataDir);
  const controller = new IosController(pluginRoot!, cache);
  await controller.init();

  const httpOrigin = controller.streamHub.getHttpOrigin();
  const wsOrigin = controller.streamHub.getWsOrigin();

  const uiMeta = {
    ui: {
      prefersBorder: false,
      csp: {
        resourceDomains: httpOrigin ? [httpOrigin] : [],
        connectDomains: [httpOrigin, wsOrigin].filter(Boolean),
      },
    },
  };

  const server = new McpServer({
    name: 'agy-ios',
    version: '1.0.0',
  });

  // ---------------------------------------------------------------------------
  // UI Resource (Antigravity MCP App side pane)
  // ---------------------------------------------------------------------------
  server.registerResource(
    'agy-ios-pane',
    APP_URI,
    {
      description: 'Interactive iOS Simulator & USB iPhone side-pane live stream with debug toolbar and one-click stop & cache cleanup.',
      mimeType: 'text/html;profile=mcp-app',
      _meta: uiMeta,
    },
    async () => {
      const html = await readAppHtml(pluginRoot!);
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: 'text/html;profile=mcp-app',
            text: html,
            _meta: uiMeta,
          },
        ],
      };
    },
  );

  server.registerResource(
    'agy-ios-screenshot',
    new ResourceTemplate('ios-screenshot://{id}', { list: undefined }),
    {
      description: 'Captured iOS Simulator screenshot binary resource for chat context attachment.',
      mimeType: 'image/jpeg',
    },
    async (uri, vars) => {
      const id = String(vars.id ?? 'latest');
      const stored = controller.getStoredScreenshot(id);
      if (!stored) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'text/plain',
              text: `Screenshot ${id} is no longer cached (it may have been cleared).`,
            },
          ],
        };
      }
      const contents: Array<
        { uri: string; mimeType: string; blob: string } | { uri: string; mimeType: string; text: string }
      > = [
        {
          uri: uri.href,
          mimeType: stored.mimeType,
          blob: stored.base64,
        },
      ];
      if (stored.metadataText) {
        contents.push({
          uri: uri.href,
          mimeType: 'text/plain',
          text: stored.metadataText,
        });
      }
      return { contents };
    },
  );

  // ---------------------------------------------------------------------------
  // 1. Open / Refresh Side Pane (also serves as aux_pane & global entrypoint)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_open_pane',
    {
      title: 'iOS Simulator',
      description:
        'Open or refresh the interactive iOS Simulator side pane (live video stream, direct touch, agent cursor overlay, quick debug toolbar, and one-click stop & cache cleanup). All parameters are optional.',
      inputSchema: {
        udid: z.string().optional().describe('Optional simulator or USB iPhone UDID to focus.'),
        autoStart: z.boolean().optional().describe('Whether to start live streaming immediately (default: true).'),
      },
      _meta: PANE_META,
    },
    async (args) => {
      try {
        if (args.udid) {
          await controller.selectOrBootDevice('select', args.udid);
        }
        if (args.autoStart !== false) {
          controller.streamHub.allowResume();
          await controller.streamHub.ensureStreaming();
        }
        const [status, devices] = await Promise.all([
          controller.getStatus(),
          controller.listAllDevices(),
        ]);
        const devLabel = status.activeDevice
          ? `${status.activeDevice.name} (${status.activeDevice.runtime}, ${status.activeDevice.logicalWidth}x${status.activeDevice.logicalHeight}pt)`
          : 'No booted device detected';
        return asText(
          `iOS Simulator side pane ready.\nActive device: ${devLabel}\nStream state: ${status.state} (${status.streamUrl})\nCache: ${formatBytes(status.cache.totalBytes)} (${status.cache.fileCount} files)`,
          { status, devices },
        );
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 2. Device Discovery & Lifecycle
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_devices',
    {
      title: 'Manage iOS Devices',
      description: 'List available iOS Simulators and USB-connected iPhones, or boot / shutdown / select a device.',
      inputSchema: {
        action: z.enum(['list', 'boot', 'shutdown', 'select']).optional().default('list'),
        udid: z.string().optional().describe('Target device UDID or simulator name.'),
        openSimulatorApp: z.boolean().optional().describe('Open macOS Simulator.app when booting (default: false).'),
      },
    },
    async (args) => {
      try {
        const res = await controller.selectOrBootDevice(args.action ?? 'list', args.udid, Boolean(args.openSimulatorApp));
        const lines: string[] = [];
        lines.push(`Active UDID: ${res.activeUdid ?? '(none)'}`);
        lines.push(`Simulators (${res.simulators.length}):`);
        for (const s of res.simulators.slice(0, 20)) {
          const mark = s.udid === res.activeUdid ? '*' : ' ';
          lines.push(` ${mark} [${s.state}] ${s.name} (${s.runtime}) — ${s.udid} (${s.logicalWidth}x${s.logicalHeight}pt)`);
        }
        if (res.physical.length > 0) {
          lines.push(`USB Physical Devices (${res.physical.length}):`);
          for (const p of res.physical) {
            lines.push(`   [${p.state}] ${p.name} (${p.runtime}) — ${p.udid}`);
          }
        }
        return asText(lines.join('\n'), res as unknown as Record<string, unknown>);
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 3. Token-Efficient UI Snapshot (Ultra-Compact DSL + Incremental Diff + OCR)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_snapshot',
    {
      title: 'Inspect iOS UI Tree',
      description:
        'Ultra-compact UI snapshot (e1 B "Login" #id x,y). Use diff=true after actions to return ONLY changed elements (10x-100x fewer tokens). Use interactiveOnly=true or filter to narrow output.',
      inputSchema: {
        udid: z.string().optional(),
        diff: z.boolean().optional().describe('Return incremental +/-/~ diff against previous snapshot.'),
        interactiveOnly: z.boolean().optional().describe('Only return buttons, inputs, tabs, cells, switches, and nodes with ids.'),
        filter: z.string().optional().describe('Case-insensitive substring filter on label/id/type.'),
        includeOcr: z.boolean().optional().describe('Force include Apple Vision OCR (auto when tree is sparse).'),
        maxNodes: z.number().int().min(10).max(400).optional(),
        verbose: z.boolean().optional().describe('Include [wxh] dimensions on each node.'),
      },
    },
    async (args) => {
      try {
        const snap = await controller.snapshotUi({
          udid: args.udid,
          diff: args.diff,
          interactiveOnly: args.interactiveOnly,
          filter: args.filter,
          includeOcr: args.includeOcr,
          maxNodes: args.maxNodes,
          verbose: args.verbose,
        });
        return asText(snap.formatted);
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 4. Structured List Rows (inspired by dsh-ios ui_rows)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_ui_rows',
    {
      title: 'Inspect List Rows',
      description: 'Compact indexed list rows ([0] "text" nums=[...] x,y) for list navigation and count assertions.',
      inputSchema: {
        udid: z.string().optional(),
      },
    },
    async (args) => {
      try {
        const res = await controller.getUiRows(args.udid);
        const lines = res.rows.map(
          (r) =>
            `[${r.index}] "${r.text.slice(0, 64)}"${r.numbers.length ? ` #(${r.numbers.join(',')})` : ''} ${Math.round(r.centerX)},${Math.round(r.centerY)}`,
        );
        return asText(`Rows (${res.rows.length}):\n${lines.join('\n')}`);
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 5. Smart Tap (ref -> id -> label -> Vision OCR -> rowIndex -> coord)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_tap',
    {
      title: 'Tap iOS Element',
      description:
        'Tap by @ref, id, label (auto Vision OCR fallback), ocrText, rowIndex, or (x,y). Broadcasts cursor to side pane.',
      inputSchema: {
        udid: z.string().optional(),
        ref: z.string().optional().describe('Ref like "e5" or "@e5" from ios_snapshot.'),
        id: z.string().optional(),
        label: z.string().optional().describe('AX label (falls back to Vision OCR automatically).'),
        ocrText: z.string().optional().describe('Visible text via Apple Vision OCR (zh/en).'),
        rowIndex: z.number().int().min(0).optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        matchIndex: z.number().int().min(0).optional(),
        holdSec: z.number().min(0).max(10).optional(),
        doubleTap: z.boolean().optional(),
        twoFingers: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        const res = await controller.smartTap(args);
        return asText(
          `tap ${Math.round(res.tapped.x)},${Math.round(res.tapped.y)} (${res.method}${res.matchedLabel ? ` "${res.matchedLabel}"` : ''})`,
        );
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 6. Swipe / Scroll
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_swipe',
    {
      title: 'Swipe iOS Screen',
      description: 'Swipe by direction (up/down/left/right) or (x1,y1)->(x2,y2).',
      inputSchema: {
        udid: z.string().optional(),
        direction: z.enum(['up', 'down', 'left', 'right']).optional(),
        x1: z.number().optional(),
        y1: z.number().optional(),
        x2: z.number().optional(),
        y2: z.number().optional(),
        durationSec: z.number().min(0.1).max(5).optional(),
      },
    },
    async (args) => {
      try {
        const res = await controller.swipe(args);
        return asText(
          `swipe ${Math.round(res.from.x)},${Math.round(res.from.y)}->${Math.round(res.to.x)},${Math.round(res.to.y)}`,
        );
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 7. Multi-Step Macro Batch (eliminates N LLM round-trips!)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_batch',
    {
      title: 'Batch iOS Actions',
      description:
        'Execute multiple UI actions (tap, swipe, type, button, waitMs, env) in ONE tool call and optionally return a compact diff snapshot. Greatly cuts LLM turns and total token usage.',
      inputSchema: {
        udid: z.string().optional(),
        steps: z
          .array(
            z.object({
              tap: z
                .object({
                  ref: z.string().optional(),
                  id: z.string().optional(),
                  label: z.string().optional(),
                  ocrText: z.string().optional(),
                  rowIndex: z.number().int().min(0).optional(),
                  x: z.number().optional(),
                  y: z.number().optional(),
                })
                .optional(),
              swipe: z
                .object({
                  direction: z.enum(['up', 'down', 'left', 'right']).optional(),
                  x1: z.number().optional(),
                  y1: z.number().optional(),
                  x2: z.number().optional(),
                  y2: z.number().optional(),
                  durationSec: z.number().min(0.1).max(5).optional(),
                })
                .optional(),
              type: z.string().optional(),
              button: z.enum(['home', 'lock', 'siri', 'side-button', 'apple-pay', 'enter', 'delete']).optional(),
              waitMs: z.number().int().min(0).max(10000).optional(),
              env: z
                .object({
                  appearance: z.enum(['dark', 'light']).optional(),
                  openUrl: z.string().optional(),
                  statusBar: z.enum(['clean', 'clear']).optional(),
                })
                .optional(),
            }),
          )
          .min(1)
          .max(20),
        returnSnapshot: z.enum(['none', 'diff', 'full']).optional().default('diff'),
      },
    },
    async (args) => {
      try {
        const res = await controller.executeBatch({
          udid: args.udid,
          steps: args.steps,
          returnSnapshot: args.returnSnapshot,
        });
        return asText(res.snapshotText ? `${res.summary}\n${res.snapshotText}` : res.summary);
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 7. Type Text & Hardware Buttons
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_type',
    {
      title: 'Type or Press Hardware Button',
      description: 'Type ASCII or Unicode/Chinese text into the focused input field, and/or press hardware keys (home, lock, siri, enter, delete).',
      inputSchema: {
        udid: z.string().optional(),
        text: z.string().optional().describe('Text to input (Unicode/Chinese automatically uses clipboard paste).'),
        button: z.enum(['home', 'lock', 'siri', 'side-button', 'apple-pay', 'enter', 'delete']).optional(),
      },
    },
    async (args) => {
      try {
        const summary = await controller.typeOrButton({
          udid: args.udid,
          text: args.text,
          button: args.button as HardwareButton | undefined,
        });
        return asText(summary);
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 8. Screenshot (fast token-saving downscaled default; fullRes=true for 3x QA)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_screenshot',
    {
      title: 'Capture iOS Screenshot',
      description:
        'Capture screenshot. Defaults to fast ~25KB downscaled JPEG (4-6x fewer vision tokens, <2ms when streaming). Set fullRes=true only for pixel-level QA.',
      inputSchema: {
        udid: z.string().optional(),
        format: z.enum(['jpeg', 'png']).optional().default('jpeg'),
        fullRes: z.boolean().optional().default(false).describe('Capture full 3x native resolution instead of token-saving fast frame.'),
      },
    },
    async (args) => {
      try {
        const shot = await controller.takeScreenshot({
          udid: args.udid,
          format: args.format,
          fullRes: args.fullRes,
        });
        const resourceUri = `ios-screenshot://${shot.resourceId}`;
        return {
          content: [
            {
              type: 'image' as const,
              data: shot.base64,
              mimeType: shot.mimeType,
            },
            {
              type: 'text' as const,
              text: `shot ${shot.logicalWidth}x${shot.logicalHeight}pt ${formatBytes(shot.bytes)} (${shot.mode}) -> ${shot.filePath}`,
            },
          ],
          structuredContent: {
            resourceId: shot.resourceId,
            resourceUri,
            fileName: shot.fileName,
            filePath: shot.filePath,
            mimeType: shot.mimeType,
            logicalWidth: shot.logicalWidth,
            logicalHeight: shot.logicalHeight,
          },
        };
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 9. App Lifecycle & Build/Run (Flutter + Xcode)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_app',
    {
      title: 'Manage / Build iOS Apps',
      description:
        'List installed user apps, launch, terminate, install .app, uninstall, or auto-detect & build_and_run a Flutter (pubspec.yaml) or Xcode (.xcworkspace/.xcodeproj) project.',
      inputSchema: {
        udid: z.string().optional(),
        action: z.enum(['list', 'launch', 'terminate', 'install', 'uninstall', 'build_and_run']),
        bundleId: z.string().optional(),
        appPath: z.string().optional(),
        projectDir: z.string().optional().describe('Absolute path to Flutter or Xcode project root for build_and_run.'),
        scheme: z.string().optional(),
        flavor: z.string().optional(),
        userOnly: z.boolean().optional().default(true),
      },
    },
    async (args) => {
      try {
        const res = await controller.manageApp(args);
        let text = res.summary;
        if (res.apps) {
          text += '\n' + res.apps.map((a) => `- ${a.name} (${a.bundleId})`).join('\n');
        }
        return asText(text, res as unknown as Record<string, unknown>);
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 10. Environment Overrides (Dark/Light, Font Size, Deep Link, Push, Privacy, Status Bar, Location)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_env',
    {
      title: 'Configure Simulator Environment',
      description:
        'Switch Dark/Light mode, Dynamic Type font size, open Deep Link URLs, send simulated Push Notifications, grant/revoke permissions, set clean 9:41 status bar, or mock GPS location.',
      inputSchema: {
        udid: z.string().optional(),
        appearance: z.enum(['dark', 'light']).optional(),
        contentSize: z
          .enum([
            'extra-small',
            'small',
            'medium',
            'large',
            'extra-large',
            'extra-extra-large',
            'extra-extra-extra-large',
            'accessibility-medium',
            'accessibility-large',
            'accessibility-extra-large',
            'accessibility-extra-extra-large',
            'accessibility-extra-extra-extra-large',
          ])
          .optional(),
        openUrl: z.string().optional().describe('Deep link or URL to open on simulator.'),
        push: z
          .object({
            bundleId: z.string(),
            title: z.string().optional(),
            body: z.string().optional(),
          })
          .optional(),
        privacy: z
          .object({
            action: z.enum(['grant', 'revoke', 'reset']),
            service: z.string().describe('e.g., all, photos, camera, location, notifications, contacts, microphone'),
            bundleId: z.string().optional(),
          })
          .optional(),
        statusBar: z.enum(['clean', 'clear']).optional().describe('"clean" sets 9:41 full battery & Wi-Fi; "clear" restores default.'),
        location: z
          .union([
            z.literal('clear'),
            z.object({ lat: z.number(), lon: z.number() }),
          ])
          .optional(),
        rotate: z.enum(['left', 'right']).optional().describe('Rotate device left or right.'),
        shake: z.boolean().optional().describe('Trigger simulator shake gesture.'),
      },
    },
    async (args) => {
      try {
        const res = await controller.setEnv(args);
        if (args.rotate) {
          const r = await controller.rotate(args.rotate, args.udid);
          res.applied.push(`rotate=${args.rotate} (${r.logicalWidth}x${r.logicalHeight}pt)`);
        }
        if (args.shake) {
          await controller.shake(args.udid);
          res.applied.push('shake');
        }
        return asText(
          `Applied environment changes on ${res.udid}: ${res.applied.join(', ') || '(none)'}`,
          res as unknown as Record<string, unknown>,
        );
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 11. Unified Logs Query
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_logs',
    {
      title: 'Read iOS Unified Logs',
      description: 'Read recent iOS Simulator unified logs filtered by process, subsystem, log level, or substring.',
      inputSchema: {
        udid: z.string().optional(),
        lastSeconds: z.number().int().min(1).max(600).optional().default(30),
        process: z.string().optional(),
        subsystem: z.string().optional(),
        level: z.enum(['default', 'info', 'debug', 'error', 'fault']).optional(),
        contains: z.string().optional(),
        maxLines: z.number().int().min(1).max(400).optional().default(100),
      },
    },
    async (args) => {
      try {
        const res = await controller.getLogs(args);
        const body = res.lines.length > 0 ? res.lines.join('\n') : '(no matching log lines)';
        return asText(`Logs (${res.lines.length}):\n${body}`);
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 12. App Sandbox Storage Inspector (inspired by callstack/mobile-dev)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_storage',
    {
      title: 'Inspect App Sandbox Storage',
      description: 'Inspect an installed simulator app container: UserDefaults plist keys/values and Documents/Caches/tmp directory sizes.',
      inputSchema: {
        udid: z.string().optional(),
        bundleId: z.string().describe('Target app bundle identifier (e.g. com.example.app).'),
      },
    },
    async (args) => {
      try {
        const report = await controller.inspectStorage(args.bundleId, args.udid);
        const dirLines = report.directories.map(
          (d) => `- ${d.name}: ${d.files} files (${formatBytes(d.bytes)})${d.sampleFiles.length ? ` [${d.sampleFiles.slice(0, 6).join(', ')}]` : ''}`,
        );
        const udKeys = report.userDefaults ? Object.keys(report.userDefaults).length : 0;
        return asText(
          `Sandbox for ${report.bundleId}\nPath: ${report.containerPath}\nUserDefaults keys: ${udKeys}\n${dirLines.join('\n')}`,
          report as unknown as Record<string, unknown>,
        );
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 13. P3 USB Physical iPhone (WebDriverAgent via iproxy)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_wda',
    {
      title: 'USB iPhone WDA Tunnel',
      description: 'Connect or disconnect a USB-connected physical iPhone running WebDriverAgent via local iproxy loopback tunnels.',
      inputSchema: {
        action: z.enum(['connect', 'disconnect', 'status']).default('status'),
        udid: z.string().optional(),
        wdaPort: z.number().int().optional().default(8100),
        mjpegPort: z.number().int().optional().default(9100),
      },
    },
    async (args) => {
      try {
        let status;
        if (args.action === 'connect') {
          status = await controller.connectWda({
            udid: args.udid,
            wdaPort: args.wdaPort,
            mjpegPort: args.mjpegPort,
          });
        } else if (args.action === 'disconnect') {
          status = await controller.disconnectWda();
        } else {
          status = controller.wda.getStatus();
        }
        return asText(
          `WDA Status: ${status.connected ? `Connected (${status.deviceName ?? status.udid} on 127.0.0.1:${status.wdaPort})` : 'Disconnected'}${status.error ? `\nNote: ${status.error}` : ''}`,
          { wda: status },
        );
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 14. One-Click Stop & Clean Cache (callable by both Agent and Side Pane UI!)
  // ---------------------------------------------------------------------------
  server.registerTool(
    'ios_stop_and_clean',
    {
      title: 'Stop Streams & Clean Cache',
      description:
        'Immediately stop all active simulator video streams, log streams, axe serve sessions, auto-clipboard sync, and USB WDA tunnels, wipe all plugin cached files, and shut down running iOS Simulators (default: true).',
      inputSchema: {
        shutdownSimulator: z.boolean().optional().default(true).describe('Shut down running iOS Simulator(s) as well (default: true).'),
        udid: z.string().optional(),
      },
    },
    async (args) => {
      try {
        const res = await controller.stopAndClean({
          shutdownSimulator: args.shutdownSimulator !== false,
          shutdownAll: args.shutdownSimulator !== false && !args.udid,
          udid: args.udid,
        });
        const [status, devices] = await Promise.all([
          controller.getStatus(),
          controller.listAllDevices(),
        ]);
        return asText(res.message, { ...res, status, devices });
      } catch (err) {
        return asError(err);
      }
    },
  );

  // ===========================================================================
  // App-Only Tools (invisible to model; exclusively drive the side-pane UI!)
  // ===========================================================================
  server.registerTool(
    'ios_app_status',
    {
      title: 'Side Pane Status',
      description: 'Internal app-only status query.',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    async () => {
      try {
        const [status, devices] = await Promise.all([
          controller.getStatus(),
          controller.listAllDevices(),
        ]);
        return asText('ok', { status, devices });
      } catch (err) {
        return asError(err);
      }
    },
  );

  server.registerTool(
    'ios_app_resume',
    {
      title: 'Resume Stream',
      description: 'Internal app-only tool to resume streaming after manual stop.',
      inputSchema: {
        udid: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        if (args.udid) {
          await controller.selectOrBootDevice('select', args.udid);
        }
        controller.streamHub.allowResume();
        await controller.streamHub.ensureStreaming();
        const status = await controller.getStatus();
        return asText('resumed', { status });
      } catch (err) {
        return asError(err);
      }
    },
  );

  server.registerTool(
    'ios_app_frame',
    {
      title: 'Fetch Single Frame',
      description: 'Internal app-only fallback frame fetcher over MCP postMessage.',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    async () => {
      try {
        const frame = await controller.streamHub.getLatestFrameBase64(true);
        return asText(frame ? 'frame' : 'empty', { frame });
      } catch (err) {
        return asError(err);
      }
    },
  );

  server.registerTool(
    'ios_app_touch',
    {
      title: 'Direct Side-Pane Touch',
      description: 'Internal app-only touch/swipe/button/rotate/shake/clipboard dispatcher.',
      inputSchema: {
        kind: z.enum([
          'tap',
          'swipe',
          'button',
          'type',
          'paste',
          'copy_to_mac',
          'rotate',
          'shake',
          'clipboard_get',
          'clipboard_set',
          'clipboard_push_mac',
          'clipboard_pull_mac',
          'clipboard_auto_sync',
        ]),
        x: z.number().optional(),
        y: z.number().optional(),
        x2: z.number().optional(),
        y2: z.number().optional(),
        durationSec: z.number().optional(),
        button: z.enum(['home', 'lock', 'siri', 'side-button', 'apple-pay', 'enter', 'delete']).optional(),
        text: z.string().optional(),
        direction: z.enum(['left', 'right']).optional(),
        enabled: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        if (args.kind === 'tap' && typeof args.x === 'number' && typeof args.y === 'number') {
          await controller.smartTap({ x: args.x, y: args.y, isUserAction: true });
        } else if (
          args.kind === 'swipe' &&
          typeof args.x === 'number' &&
          typeof args.y === 'number' &&
          typeof args.x2 === 'number' &&
          typeof args.y2 === 'number'
        ) {
          await controller.swipe({
            x1: args.x,
            y1: args.y,
            x2: args.x2,
            y2: args.y2,
            durationSec: args.durationSec ?? 0.25,
            isUserAction: true,
          });
        } else if (args.kind === 'button' && args.button) {
          await controller.typeOrButton({ button: args.button, isUserAction: true });
        } else if (args.kind === 'type' && args.text) {
          await controller.typeOrButton({ text: args.text, isUserAction: true });
        } else if (args.kind === 'paste') {
          const res = await controller.pasteIntoFocusedField(args.text);
          return asText(`pasted via ${res.method}`, { ok: true, ...res });
        } else if (args.kind === 'copy_to_mac') {
          const res = await controller.copyFromFocusedFieldToMac();
          return asText(`copied ${res.text.length} chars`, { ok: true, ...res });
        } else if (args.kind === 'clipboard_auto_sync') {
          const enabled = await controller.setAutoSyncClipboard(Boolean(args.enabled));
          return asText(enabled ? 'auto-sync enabled' : 'auto-sync disabled', { ok: true, enabled });
        } else if (args.kind === 'rotate') {
          const r = await controller.rotate(args.direction ?? 'right');
          return asText('rotated', { ok: true, ...r });
        } else if (args.kind === 'shake') {
          const msg = await controller.shake();
          return asText(msg, { ok: true, message: msg });
        } else if (args.kind === 'clipboard_get') {
          const res = await controller.syncClipboard('get');
          return asText(res.message, { ok: true, ...res });
        } else if (args.kind === 'clipboard_set') {
          const res = await controller.syncClipboard('set', args.text ?? '');
          return asText(res.message, { ok: true, ...res });
        } else if (args.kind === 'clipboard_push_mac') {
          const res = await controller.syncClipboard('push_mac');
          return asText(res.message, { ok: true, ...res });
        } else if (args.kind === 'clipboard_pull_mac') {
          const res = await controller.syncClipboard('pull_to_mac');
          return asText(res.message, { ok: true, ...res });
        }
        return asText('ok', { ok: true });
      } catch (err) {
        return asError(err);
      }
    },
  );

  server.registerTool(
    'ios_app_pick_element',
    {
      title: 'Pick Element at Point',
      description: 'Internal app-only hit-test + screenshot capture for attaching context pills to chat.',
      inputSchema: {
        x: z.number(),
        y: z.number(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        const picked = await controller.pickElementAt(args.x, args.y);
        return asText('picked', {
          x: picked.x,
          y: picked.y,
          node: picked.node,
          ocrHit: picked.ocrHit,
          screenshotId: picked.screenshotId,
          screenshotUri: `ios-screenshot://${picked.screenshotId}`,
          fileName: picked.fileName,
          screenshotPath: picked.screenshotPath,
          summary: picked.summary,
          device: picked.device,
        });
      } catch (err) {
        return asError(err);
      }
    },
  );

  // Graceful shutdown on parent exit — guarantees zero zombie streams
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await controller.dispose().catch(() => undefined);
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  process.stdin.once('end', () => void shutdown());

  // Never let a transient async rejection or socket error crash the MCP server into MCP_SERVER_STATUS_ERROR
  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
    process.stderr.write(`[agy-ios] Caught unhandledRejection: ${msg}\n`);
  });
  process.on('uncaughtException', (err) => {
    process.stderr.write(`[agy-ios] Caught uncaughtException: ${err.stack || err.message}\n`);
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`[agy-ios] Fatal startup error: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
