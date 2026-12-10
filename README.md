# agy-ios

专为 **Google Antigravity** 打造的原生 **iOS 模拟器 & USB 真机**插件（基于 MCP Apps `aux_pane` 侧边栏）。

无需切窗，直接把可实时触控的 iOS 模拟器嵌进 Antigravity 右侧边栏——支持鼠标点击/拖拽、Mac 键盘中英文直输与 `⌘V`/`⌘C`、剪贴板自动双向同步、AXe 无障碍树 + Apple Vision OCR 双定位、Agent 操作光标可视化、截屏/点选组件一键发给 AI，以及**一键关闭后台进程并清理缓存**。

---

## 核心特性

### 1. 右侧边栏实时交互（Antigravity MCP App）
- **30 FPS 二进制 WebSocket + `<canvas>` 零积压渲染**：基于 `axe stream-video` 30 FPS 采集、FNV-1a 静态帧去重（静默画面节省 80%+ 带宽）、二进制 WebSocket 背压丢旧帧与 `createImageBitmap` 硬件解码，保留 HTTP MJPEG 与 MCP 帧拉取双兜底。
- **亚毫秒级直通触控与常驻 `axe serve`**：侧边栏点击/滑动/按键直接走本机 WebSocket 快路径 + 30 秒设备缓存 + 常驻 `axe serve` 会话进程，彻底消除每次点击重复拉起 `simctl` / `devicectl` / `axe` 的冷启动开销。
- **无感中英文输入与剪贴板互通**：
  - 点击画面上的输入框即可直接用 Mac 键盘打中英文（原生 IME `compositionend` 监听），无需切到额外输入面板；中文输入采用**无痕剪贴板备份 + 自动还原**，不覆盖原有剪贴板。
  - 画面聚焦时支持 **`⌘V`** 粘贴到模拟器、**`⌘C`** 复制回 Mac。
  - **剪贴板自动双向同步**（默认开启，可在「视图与设置」中随时切换），侧边栏休眠或关闭时自动停止轮询。

### 2. 人机协同（专为 Antigravity 设计）
- **截图发给 AI**：一键截取当前模拟器画面，通过 MCP `resource_link`（`ios-screenshot://...`）作为真实图片附件挂到你的下一条对话。
- **点选组件发给 AI**：开启后点击屏幕中的任意按钮或文字（不触发 App 点击），自动提取无障碍节点（类型、`label`、`identifier`、坐标框）或 OCR 文本，连同当前截屏一起挂到对话框。
- **Agent 操作光标可视化**：当 Agent 调用点击或滑动工具时，侧边栏画面会实时渲染动效波纹、滑动虚线轨迹与命中方式标签。

### 3. 一键关闭并清理缓存
- 顶部醒目的 **`关闭并清缓存`** 分体按钮：
  - **停止推流并清理缓存**：立刻终止所有后台推流、日志监听、剪贴板同步与 USB WDA 隧道进程，清空插件缓存目录（截图/OCR/临时文件）并进入静默待机态（绝不后台自启）。
  - **关闭模拟器并彻底清理**：同时执行 `xcrun simctl shutdown` 释放模拟器内存。
- 页脚与下拉菜单实时展示当前缓存占用、文件数与活跃后台进程数；侧边栏无连接超过 25 秒也会自动停流休眠。

### 4. Agent 工具链：AXe + Apple Vision OCR + Flutter / Xcode
- **低 Token UI 快照（`ios_snapshot`）**：压缩无障碍树并分配 `@e1`、`@e2` 短引用；当界面无障碍树稀疏（如 Flutter 自绘控件）时自动附带 **Apple Vision OCR**（原生 Swift 编译 `bin/vision-ocr`，支持简繁中文与英文）。
- **智能定位点击（`ios_tap`）**：支持 `@ref`、`id`、`label`（未命中时自动 fallback 到 Vision OCR）、`ocrText`、`rowIndex` 与逻辑坐标。
- **列表行解析（`ios_ui_rows`）**：将列表按行分组并提取行内数字，适合长列表导航与计数验证。
- **环境与调试**：深浅色切换、9:41 满电演示状态栏、动态字体大小、Deep Link、模拟推送、权限控制、App 沙盒 `UserDefaults` 与目录查看、实时 unified logs 过滤抽屉。
- **Flutter & Xcode 一键构建运行**：`ios_app(action="build_and_run")` 自动识别 `pubspec.yaml` 或 `.xcworkspace` / `.xcodeproj`。
- **USB 真机支持（WDA）**：通过 `iproxy` 建立本地回环隧道连接运行 WebDriverAgent 的物理 iPhone。

---

## 环境要求

- **macOS** + **Xcode**（包含 iOS Simulator Runtime 与 `swiftc`）
- **Node.js ≥ 20**
- **[AXe](https://github.com/cameroncooke/AXe)**（核心无障碍树、触控与视频流底座）：
  ```bash
  brew install cameroncooke/axe/axe
  ```
- *（可选，仅 USB 真机需要）* `libimobiledevice`（提供 `iproxy`）及在真机上运行的 `WebDriverAgentRunner`：
  ```bash
  brew install libimobiledevice
  ```

---

## 快速安装

### 方式一：一句提示词让 Antigravity 自动安装（推荐）

直接把下面这段话复制到 Antigravity 对话框发给 Agent，它会自动完成克隆、检查依赖、编译构建并热加载插件：

```text
请帮我安装 Antigravity 插件 https://github.com/whosCalvin/agy-ios ：克隆到本地后检查是否已安装 axe（如未安装通过 `brew install cameroncooke/axe/axe` 安装），执行 `npm install && bash scripts/install-plugin.sh` 完成构建并链接到 `~/.gemini/config/plugins/agy-ios`，最后刷新 MCP 服务并告诉我怎么打开右侧边栏。
```

### 方式二：手动命令行安装

```bash
git clone https://github.com/whosCalvin/agy-ios.git
cd agy-ios
npm install
bash scripts/install-plugin.sh
```

`scripts/install-plugin.sh` 会自动完成三步：
1. 使用 `swiftc` 编译原生 `bin/vision-ocr`（基于 macOS `Vision.framework`，零外部依赖）；
2. 构建单文件 MCP App 前端界面（`dist/ui/index.html`）与 TypeScript MCP Server（`dist/server/index.js`）；
3. 将仓库软链接到 `~/.gemini/config/plugins/agy-ios`（Antigravity 会自动发现并加载插件）。

安装完成后，在 Antigravity 右侧边栏点击 **`+`** 选择 **iOS Simulator** 即可打开面板，或在对话中直接让 Agent 调用 `ios_open_pane`。

---

## 架构概览

```text
agy-ios/
├── plugin.json                  # Antigravity 插件清单与入口定义
├── mcp_config.json              # 本地 MCP Server 启动配置
├── assets/logo.svg              # 插件图标
├── skills/agy-ios/SKILL.md      # 配套 Agent 使用规范与定位优先级策略
├── swift/vision-ocr.swift       # 原生 macOS Vision.framework OCR 源码
├── src/
│   ├── index.ts                 # MCP Server（14 个 Agent 工具 + 5 个 App 专用工具 + ui:// / ios-screenshot:// 资源）
│   ├── controller.ts            # 统一设备与交互编排层
│   ├── cache.ts                 # 受管缓存目录统计、自动裁剪与一键清零
│   ├── stream/stream-hub.ts     # 本机回环 HTTP/MJPEG + WebSocket 光标/日志推送 + 剪贴板自动同步 + 进程托管
│   └── drivers/
│       ├── axe.ts               # AXe 封装、低 Token UI 树压缩、行提取、无痕中文粘贴
│       ├── simctl.ts            # simctl / devicectl / xcodebuild / flutter / 沙盒与日志封装
│       ├── ocr.ts               # Apple Vision OCR 调用与中文容错匹配
│       └── wda.ts               # USB 真机 iproxy + WebDriverAgent 隧道驱动
├── ui/                          # Antigravity MCP App 侧边栏单文件前端（@modelcontextprotocol/ext-apps）
├── scripts/install-plugin.sh    # 一键构建并链接到 ~/.gemini/config/plugins/agy-ios
└── tests/core.test.ts           # 核心单元测试（Vitest）
```

---

## Agent MCP 工具一览（15 个）

| 工具名 | 说明 |
| :--- | :--- |
| `ios_open_pane` | 打开或刷新 Antigravity 右侧边栏 iOS Simulator 交互面板 |
| `ios_devices` | 列出模拟器与 USB 真机，执行 `boot` / `shutdown` / `select` |
| `ios_snapshot` | 超紧凑 UI 快照 DSL（支持 `diff: true` 增量变更、`interactiveOnly` 与 `filter`，自动兜底 Apple Vision OCR） |
| `ios_ui_rows` | 列表行结构化解析与行内数字提取 |
| `ios_tap` | 智能点击（支持 `e5` / `id` / `label` / `ocrText` / `rowIndex` / 坐标，自动广播操作光标） |
| `ios_swipe` | 方向滑动或起止坐标拖拽 |
| `ios_batch` | 多步宏批处理（单次工具调用串联点击、输入、滑动、等待、环境切换并返回增量 diff，大幅减少 LLM 轮次） |
| `ios_type` | 输入 ASCII 或中文文本（无痕剪贴板保护）及硬件按键 |
| `ios_screenshot` | 默认 3ms 复用内存压缩帧（省 4–6 倍视觉 Token）；按需传 `fullRes: true` 获取 3x 原图 |
| `ios_app` | App 列表、启动、终止、安装、卸载，以及 Flutter / Xcode 自动构建运行 |
| `ios_env` | 深浅色、9:41 状态栏、动态字号、Deep Link、模拟推送、权限、模拟定位、旋转、摇一摇 |
| `ios_logs` | 按进程、子系统、日志级别、关键词查询 unified logs |
| `ios_storage` | 查看 App 沙盒 `UserDefaults` 及 `Documents` / `Caches` / `tmp` 目录占用 |
| `ios_wda` | 连接或断开 USB 真机 WebDriverAgent 隧道 |
| `ios_stop_and_clean` | 一键停止全部后台推流/日志/隧道进程并清空缓存（可选关闭模拟器） |

---

## 开发与测试

```bash
npm run typecheck   # 校验 Server 与 UI TypeScript 类型
npm run build       # 编译 Swift OCR + 单文件 UI + MCP Server
npm test            # 运行单元测试
```

---

## 致谢与灵感来源

本项目专为 Antigravity 生态构建，设计上综合吸收了以下优秀开源项目的思路与底层工具：
- [ZSeven-W/dsh-ios](https://github.com/ZSeven-W/dsh-ios) — 侧边栏实时交互流、Vision OCR 兜底与列表行工具设计
- [cameroncooke/AXe](https://github.com/cameroncooke/AXe) — 轻量高性能的 iOS 无障碍树、HID 输入与原生视频流 CLI
- [AndrewKochulab/sim-mirror](https://github.com/AndrewKochulab/sim-mirror) — Agent 操作光标叠加与低 Token 快照理念
- [callstackincubator/mobile-dev](https://github.com/callstackincubator/mobile-dev) — MCP App 调试面板与沙盒存储查看体验
- [EvanBacon/serve-sim](https://github.com/EvanBacon/serve-sim) — 零侵入 iOS 模拟器浏览器交互流启发

## License

[MIT](./LICENSE)
