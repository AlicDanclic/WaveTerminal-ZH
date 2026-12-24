// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0
// Modified by AlicDanclic for WaveTerminal-ZH (2026-12-24).

export const CHORD_TIMEOUT = 2000;

// 标签页切回前台时派发的自定义事件（见 frontend/wave.ts reinitWave 与 TermWrap）
// 非活动标签是一个被移出屏幕的 WebContentsView，回到屏幕时 Chromium 不会自动重绘，
// 终端（尤其 WebGL 渲染器）需要收到这个信号后自己做一次全量 refresh。
export const TabActivatedEvent = "wave:tab-activated";
