---
name: agy-ios
description: Use the AGY iOS Simulator & USB iPhone plugin to open the live interactive side pane, inspect accessibility trees with Apple Vision OCR fallback, drive iOS apps (Flutter & Xcode), test dark/light/deep-link/push environments, read unified logs, and stop streams & clean cache.
---

# AGY iOS Simulator Workflow

When testing, debugging, or verifying an iOS app (Flutter, SwiftUI, UIKit, or React Native) on macOS:

## 1. Open the interactive side pane first (when visual inspection helps)
- Call `ios_open_pane({})` to open the live iOS Simulator panel in Antigravity's side pane.
- The user can directly tap, drag, switch devices, pick elements to attach to chat, or click **「停止并清缓存」** at any time.

## 2. Inspect before acting (token-efficient)
- Start with `ios_snapshot()` instead of taking repeated full-resolution screenshots. It returns compact `@e1`, `@e2` refs and logical coordinates.
- If the app uses custom rendering (e.g., Flutter canvas without complete Semantics) and `ios_snapshot()` has few nodes, it automatically includes **Apple Vision OCR** items — or pass `includeOcr: true`.
- For long lists or counters, call `ios_ui_rows()` to get indexed rows (`[0]`, `[1]`, ...) with parsed numbers.

## 3. Drive UI with smart targeting
- Prefer `ios_tap(ref: "@e5")`, `ios_tap(id: "...")`, or `ios_tap(label: "登录")`.
- `ios_tap(label: ...)` automatically falls back to **Apple Vision OCR** if the label isn't in the Accessibility Tree; use `ios_tap(ocrText: "...")` to target visible text directly.
- Use `ios_swipe(direction: "up"|"down"|"left"|"right")` for scrolling, and `ios_type(text: "...")` for ASCII or Chinese text input.

## 4. Verify & debug cleanly
- Use `ios_env` to quickly verify dark/light mode, Dynamic Type sizes, deep links (`openUrl`), push notifications, permissions, and clean `9:41` status bars.
- Use `ios_screenshot()` when visual inspection is required (returns an inline image).
- Use `ios_logs(level: "error", lastSeconds: 30)` and `ios_storage(bundleId: "...")` for runtime debugging.
- Use `ios_app(action: "build_and_run", projectDir: "/abs/path")` to auto-detect and build/install/launch Flutter or Xcode projects.

## 5. Clean up when finished
- If the user asks to stop, close, or clean up simulator resources/cache, call `ios_stop_and_clean(shutdownSimulator: false)` (or `true` if they also want the simulator shut down).
