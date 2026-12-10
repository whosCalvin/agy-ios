export type DeviceKind = 'simulator' | 'physical';

export interface DeviceInfo {
  kind: DeviceKind;
  udid: string;
  name: string;
  state: 'Booted' | 'Shutdown' | 'Connected' | string;
  runtime: string;
  osVersion: string;
  logicalWidth: number;
  logicalHeight: number;
  scale: number;
}

export interface UiNode {
  ref: string;
  type: string;
  label?: string;
  identifier?: string;
  title?: string;
  value?: string;
  enabled: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  depth: number;
}

export interface UiSnapshot {
  udid: string;
  logicalWidth: number;
  logicalHeight: number;
  nodeCount: number;
  totalRawNodes: number;
  nodes: UiNode[];
  ocrItems?: OcrItem[];
}

export interface UiRow {
  index: number;
  text: string;
  labels: string[];
  numbers: number[];
  refs: string[];
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface OcrItem {
  text: string;
  confidence: number;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface OcrResponse {
  imageWidth: number;
  imageHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  scale: number;
  items: OcrItem[];
}

export interface AgentActionEvent {
  id: string;
  kind: 'tap' | 'swipe' | 'type' | 'button';
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  label?: string;
  method?: 'ref' | 'id' | 'label' | 'ocr' | 'row' | 'coord' | 'wda' | 'user';
  ts: number;
}

export interface CacheBreakdown {
  screenshots: number;
  ocr: number;
  logs: number;
  temp: number;
}

export interface CacheStats {
  cacheDir: string;
  totalBytes: number;
  fileCount: number;
  breakdown: CacheBreakdown;
}

export interface StopCleanResult {
  stoppedProcesses: string[];
  freedBytes: number;
  deletedFiles: number;
  simulatorShutdown: boolean;
  udid?: string;
  message: string;
}

export interface WdaStatus {
  connected: boolean;
  udid?: string;
  deviceName?: string;
  wdaPort: number;
  mjpegPort: number;
  sessionId?: string;
  error?: string;
}

export interface StreamMetrics {
  fps: number;
  avgFrameBytes: number;
  sentFrames: number;
  skippedStaticFrames: number;
  savedBytes: number;
}

export interface StreamStatus {
  state: 'streaming' | 'idle' | 'stopped' | 'error';
  engine: 'axe-mjpeg' | 'simctl-mjpeg' | 'wda-mjpeg' | 'none';
  httpOrigin: string;
  wsOrigin: string;
  streamUrl: string;
  activeDevice: DeviceInfo | null;
  activeProcesses: string[];
  cache: CacheStats;
  wda: WdaStatus;
  logsStreaming: boolean;
  autoSyncClipboard: boolean;
  appearance?: 'dark' | 'light' | null;
  manuallyStopped: boolean;
  metrics?: StreamMetrics;
  lastError?: string;
}
