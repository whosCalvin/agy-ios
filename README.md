# agy-ios

专为 **Google Antigravity** 打造的原生 **iOS 模拟器 & USB 真机**插件（基于 MCP Apps `aux_pane` 侧边栏），参考 `dsh-ios`、`serve-sim`、`AXe`、`sim-mirror` 与 `callstack/mobile-dev` 集百家之长，专注 iOS 生态。

## 核心特性

- **Antigravity 右侧边栏实时交互流（MCP App）**：20 FPS MJPEG 实时画面 + 自动 MCP 帧拉取降级，支持鼠标直接点按、滑动、Home 键、中英文输入。
- **一键停止并清理缓存（解决后台进程与缓存堆积痛点）**：顶部醒目分体按钮，支持：
  - **一键停止并清缓存**：立刻杀死推流、日志流和 WDA 隧道进程，清空插件截图/OCR/临时缓存，并进入静默待机态（绝不偷偷自启）。
  - **关闭模拟器 + 彻底清缓存**：一并执行 `xcrun simctl shutdown` 释放内存。
  - 页脚与下拉菜单实时展示当前缓存体积、文件数与活跃后台进程数。
- **AXe 无障碍树 + Apple Vision OCR 双定位**：
  - 压缩版低 Token UI 快照（`@e1`、`@e2` 短引用）。
  - 原生 Swift 编译的 `bin/vision-ocr`（基于 macOS `Vision.framework`，支持简繁中文与英文），当无障碍树缺失（如 Flutter 自绘控件）时自动兜底文字定位。
  - 列表行提取（`ios_ui_rows`），自动解析行内数字计数器。
- **Agent 操作光标可视化**：Agent 执行点击、滑动时，侧边栏画面实时叠加动效波纹、滑动路径和定位方式标签。
- **Antigravity 人机协同（拾取元素 / 截屏发对话）**：开启侧边栏「拾取元素」模式点击屏幕，或直接点「截屏发对话」，通过 `updateModelContext()` 把真实图片资源（`ios-screenshot://...`）与元素节点附带为下一条对话的上下文胶囊。
- **完整视图控制与调试工具栏**：支持 `适应` / `S` / `M` / `L` / `50%–125%` 缩放、拟真机身/细边框/无边框外壳切换、Home、锁屏、旋转、摇一摇、双向剪贴板同步、深/浅色切换、9:41 满电状态栏、Deep Link、动态字体大小、模拟推送、权限管理、App 沙盒 `UserDefaults` 与目录查看、实时 unified logs 抽屉。
- **Flutter & Xcode 一键构建运行**：`ios_app(action="build_and_run")` 自动识别 `pubspec.yaml` 或 `.xcworkspace`/`.xcodeproj`。
- **USB 真机支持（WDA）**：通过 `iproxy` 建立 WebDriverAgent 本地回环隧道（控制 + MJPEG）。

## 环境要求

- macOS + Xcode（含 iOS Simulator Runtime）
- Node.js ≥ 20
- [AXe](https://github.com/cameroncooke/AXe)：`brew install cameroncooke/axe/axe`
- （可选，USB 真机）`brew install libimobiledevice`（提供 `iproxy`）及真机运行的 `WebDriverAgentRunner`

## 构建与安装到 Antigravity

```bash
npm install
npm run build
bash scripts/install-plugin.sh
```

脚本会把本仓库软链接到 `~/.gemini/config/plugins/agy-ios`，Antigravity 会自动发现并加载插件（在右侧边栏 `+` 菜单选择 **iOS Simulator**，或在对话中让 Agent 调用 `ios_open_pane`）。

## MCP 工具一览（14 个 Agent 工具）

| 工具名 | 用途 |
| :--- | :--- |
| `ios_open_pane` | 打开或刷新 Antigravity 右侧边栏 iOS 模拟器面板 |
| `ios_devices` | 列出模拟器/USB 真机，执行 `boot` / `shutdown` / `select` |
| `ios_snapshot` | 低 Token 无障碍 UI 快照（稀疏时自动附带 Vision OCR） |
| `ios_ui_rows` | 列表行结构化解析与数字提取 |
| `ios_tap` | 智能点击（支持 `@ref` / `id` / `label` / `ocrText` / `rowIndex` / 坐标） |
| `ios_swipe` | 方向滑动或起止坐标拖拽 |
| `ios_type` | 输入 ASCII 或中文文本（中文自动走剪贴板粘贴）及硬件按键 |
| `ios_screenshot` | 截屏存入受管缓存并返回内联图像 |
| `ios_app` | App 列表、启动、终止、安装、卸载，以及 Flutter/Xcode 自动构建运行 |
| `ios_env` | 深浅色、字号、Deep Link、模拟推送、权限、9:41 状态栏、模拟定位 |
| `ios_logs` | 按进程/级别/关键词查询 iOS unified logs |
| `ios_storage` | 查看 App 沙盒 `UserDefaults` 与目录占用 |
| `ios_wda` | 连接/断开 USB 真机 WebDriverAgent 隧道 |
| `ios_stop_and_clean` | 一键停止全部后台进程并清理插件缓存（可选关闭模拟器） |

## 测试

```bash
npm run typecheck
npm test
```
