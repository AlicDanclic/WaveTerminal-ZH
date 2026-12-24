// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0
// Modified by AlicDanclic for WaveTerminal-ZH (2026-12-24).

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { setBadge } from "@/app/store/badge";
import { getFileSubject } from "@/app/store/wps";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import {
    fetchWaveFile,
    getApi,
    getOverrideConfigAtom,
    getSettingsKeyAtom,
    globalStore,
    isDev,
    openLink,
    WOS,
} from "@/store/global";
import * as services from "@/store/services";
import { PLATFORM, PlatformMacOS } from "@/util/platformutil";
import { TabActivatedEvent } from "@/util/sharedconst";
import { base64ToArray, fireAndForget } from "@/util/util";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import * as TermTypes from "@xterm/xterm";
import { Terminal } from "@xterm/xterm";
import debug from "debug";
import * as jotai from "jotai";
import { debounce } from "throttle-debounce";
import {
    handleOsc16162Command,
    handleOsc52Command,
    handleOsc7Command,
    isClaudeCodeCommand,
    type ShellIntegrationStatus,
} from "./osc-handlers";
import { makeTermLinkHandlers } from "./term-links";
import {
    bufferLinesToText,
    computeTuiWheelSteps,
    createTempFileFromBlob,
    extractAllClipboardData,
    normalizeCursorStyle,
    quoteForPosixShell,
    trimTerminalSelection,
} from "./termutil";

const dlog = debug("wave:termwrap");

const TermFileName = "term";
const TermCacheFileName = "cache:term:full";
export const MainSessionId = "main";

// 块内多会话：主会话用 "term"/"cache:term:full"，附加会话用 "term:<sid>"/"cache:term:full:<sid>"
// 附加会话也必须有序列化快照：term:<sid> 是 2MB 环形原始字节文件，绕满后
// 回放只能从半截 ANSI 流开始，全屏 TUI（alt-screen）无法重建。
export function termFileNameForSession(sessionId?: string): string {
    const sid = sessionId ?? MainSessionId;
    if (sid === MainSessionId || sid === "") {
        return TermFileName;
    }
    return TermFileName + ":" + sid;
}

export function termCacheFileNameForSession(sessionId?: string): string {
    const sid = sessionId ?? MainSessionId;
    if (sid === MainSessionId || sid === "") {
        return TermCacheFileName;
    }
    return TermCacheFileName + ":" + sid;
}
const MinDataProcessedForCache = 100 * 1024;
export const SupportsImageInput = true;
const MaxRepaintTransactionMs = 2000;

// detect webgl support
function detectWebGLSupport(): boolean {
    try {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("webgl2");
        return !!ctx;
    } catch (e) {
        return false;
    }
}

export const WebGLSupported = detectWebGLSupport();
let loggedWebGL = false;

type TermWrapOptions = {
    keydownHandler?: (e: KeyboardEvent) => boolean;
    useWebGl?: boolean;
    sendDataHandler?: (data: string) => void;
    nodeModel?: BlockNodeModel;
    sessionId?: string;
};

export class TermWrap {
    tabId: string;
    blockId: string;
    ptyOffset: number;
    dataBytesProcessed: number;
    terminal: Terminal;
    connectElem: HTMLDivElement;
    fitAddon: FitAddon;
    searchAddon: SearchAddon;
    serializeAddon: SerializeAddon;
    mainFileSubject: SubjectWithRef<WSFileEventData>;
    loaded: boolean;
    heldData: Uint8Array[];
    handleResize_debounced: () => void;
    repaintTerminal_debounced: ReturnType<typeof debounce>;
    hasResized: boolean;
    multiInputCallback: (data: string) => void;
    sendDataHandler: (data: string) => void;
    onSearchResultsDidChange?: (result: { resultIndex: number; resultCount: number }) => void;
    toDispose: TermTypes.IDisposable[] = [];
    webglAddon: WebglAddon | null = null;
    webglContextLossDisposable: TermTypes.IDisposable | null = null;
    webglEnabledAtom: jotai.PrimitiveAtom<boolean>;
    pasteActive: boolean = false;
    lastUpdated: number;
    promptMarkers: TermTypes.IMarker[] = [];
    shellIntegrationStatusAtom: jotai.PrimitiveAtom<ShellIntegrationStatus | null>;
    lastCommandAtom: jotai.PrimitiveAtom<string | null>;
    claudeCodeActiveAtom: jotai.PrimitiveAtom<boolean>;
    nodeModel: BlockNodeModel; // this can be null
    sessionId: string;
    termFileName: string;
    termCacheFileName: string;
    hoveredLinkUri: string | null = null;
    onLinkHover?: (uri: string | null, mouseX: number, mouseY: number, showUrl: boolean) => void;

    // 全屏 TUI（alternate screen + SGR 鼠标上报）滚轮转发状态
    sgrMouseEncoding: boolean = false;
    tuiWheelAccum: number = 0;

    // Paste deduplication
    // xterm.js paste() method triggers onData event, which can cause duplicate sends
    lastPasteData: string = "";
    lastPasteTime: number = 0;

    // dev only (for debugging)
    recentWrites: { idx: number; data: string; ts: number }[] = [];
    recentWritesCounter: number = 0;

    // for repaint transaction scrolling behavior
    lastClearScrollbackTs: number = 0;
    lastMode2026SetTs: number = 0;
    lastMode2026ResetTs: number = 0;
    inSyncTransaction: boolean = false;
    inRepaintTransaction: boolean = false;

    constructor(
        tabId: string,
        blockId: string,
        connectElem: HTMLDivElement,
        options: TermTypes.ITerminalOptions & TermTypes.ITerminalInitOnlyOptions,
        waveOptions: TermWrapOptions
    ) {
        this.loaded = false;
        this.tabId = tabId;
        this.blockId = blockId;
        this.sendDataHandler = waveOptions.sendDataHandler;
        this.nodeModel = waveOptions.nodeModel;
        this.sessionId = waveOptions.sessionId ?? MainSessionId;
        this.termFileName = termFileNameForSession(this.sessionId);
        this.termCacheFileName = termCacheFileNameForSession(this.sessionId);
        this.ptyOffset = 0;
        this.dataBytesProcessed = 0;
        this.hasResized = false;
        this.lastUpdated = Date.now();
        this.promptMarkers = [];
        this.shellIntegrationStatusAtom = jotai.atom(null) as jotai.PrimitiveAtom<ShellIntegrationStatus | null>;
        this.lastCommandAtom = jotai.atom(null) as jotai.PrimitiveAtom<string | null>;
        this.claudeCodeActiveAtom = jotai.atom(false);
        this.webglEnabledAtom = jotai.atom(false) as jotai.PrimitiveAtom<boolean>;
        const linkHandlers = makeTermLinkHandlers(
            PLATFORM === PlatformMacOS,
            (uri) => fireAndForget(() => openLink(uri)),
            (uri, x, y, showUrl) => {
                this.hoveredLinkUri = uri;
                this.onLinkHover?.(uri, x, y, showUrl);
            }
        );
        this.terminal = new Terminal({
            ...options,
            linkHandler: {
                activate: linkHandlers.activate,
                hover: linkHandlers.osc8Hover,
                leave: linkHandlers.leave,
            },
        });
        this.fitAddon = new FitAddon();
        this.serializeAddon = new SerializeAddon();
        this.searchAddon = new SearchAddon();
        this.terminal.loadAddon(this.searchAddon);
        this.terminal.loadAddon(this.fitAddon);
        this.terminal.loadAddon(this.serializeAddon);
        this.terminal.loadAddon(
            new WebLinksAddon(linkHandlers.activate, { hover: linkHandlers.hover, leave: linkHandlers.leave })
        );
        this.setTermRenderer(WebGLSupported && waveOptions.useWebGl ? "webgl" : "dom");
        // Register OSC handlers
        this.terminal.parser.registerOscHandler(7, (data: string) => {
            try {
                return handleOsc7Command(data, this.blockId, this.loaded);
            } catch (e) {
                console.error("[termwrap] osc 7 handler error", this.blockId, e);
                return false;
            }
        });
        this.terminal.parser.registerOscHandler(52, (data: string) => {
            try {
                return handleOsc52Command(data, this.blockId, this.loaded, this);
            } catch (e) {
                console.error("[termwrap] osc 52 handler error", this.blockId, e);
                return false;
            }
        });
        this.terminal.parser.registerOscHandler(16162, (data: string) => {
            try {
                return handleOsc16162Command(data, this.blockId, this.loaded, this);
            } catch (e) {
                console.error("[termwrap] osc 16162 handler error", this.blockId, e);
                return false;
            }
        });
        // 记住应用是否开启了 SGR 鼠标编码（CSI ?1006h / ?1006l）：
        // 全屏 TUI 的滚轮转发需要按 SGR 格式回发鼠标报告。
        this.toDispose.push(
            this.terminal.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
                const has = (code: number) =>
                    (params ?? []).some((p) => (Array.isArray(p) ? p.includes(code) : p === code));
                if (has(1006)) {
                    this.sgrMouseEncoding = true;
                }
                if (has(1049)) {
                    this.tuiWheelAccum = 0;
                }
                return false;
            })
        );
        this.toDispose.push(
            this.terminal.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
                const has = (code: number) =>
                    (params ?? []).some((p) => (Array.isArray(p) ? p.includes(code) : p === code));
                if (has(1006)) {
                    this.sgrMouseEncoding = false;
                }
                if (has(1049)) {
                    this.tuiWheelAccum = 0;
                }
                return false;
            })
        );
        this.toDispose.push(
            this.terminal.parser.registerCsiHandler({ final: "J" }, (params) => {
                if (params == null || params.length < 1) {
                    return false;
                }
                if (params[0] === 3) {
                    this.lastClearScrollbackTs = Date.now();
                    if (this.inSyncTransaction) {
                        console.log("[termwrap] repaint transaction starting");
                        this.inRepaintTransaction = true;
                    }
                }
                return false;
            })
        );
        this.toDispose.push(
            this.terminal.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
                if (params == null || params.length < 1) {
                    return false;
                }
                if (params[0] === 2026) {
                    this.lastMode2026SetTs = Date.now();
                    this.inSyncTransaction = true;
                }
                return false;
            })
        );
        this.toDispose.push(
            this.terminal.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
                if (params == null || params.length < 1) {
                    return false;
                }
                if (params[0] === 2026) {
                    this.lastMode2026ResetTs = Date.now();
                    this.inSyncTransaction = false;
                    const wasRepaint = this.inRepaintTransaction;
                    this.inRepaintTransaction = false;
                    if (wasRepaint && Date.now() - this.lastClearScrollbackTs <= MaxRepaintTransactionMs) {
                        // 只有用户本来就在底部时才跟随回到底部；已经上滚查看历史时不要把他拽回去
                        const atBottom =
                            this.terminal.buffer.active.baseY - this.terminal.buffer.active.viewportY <= 1;
                        if (atBottom) {
                            setTimeout(() => {
                                console.log("[termwrap] repaint transaction complete, scrolling to bottom");
                                this.terminal.scrollToBottom();
                            }, 20);
                        }
                    }
                }
                return false;
            })
        );
        this.toDispose.push(
            this.terminal.onBell(() => {
                if (!this.loaded) {
                    return true;
                }
                console.log("BEL received in terminal", this.blockId);
                const bellSoundEnabled =
                    globalStore.get(getOverrideConfigAtom(this.blockId, "term:bellsound")) ?? false;
                if (bellSoundEnabled) {
                    fireAndForget(() => RpcApi.ElectronSystemBellCommand(TabRpcClient, { route: "electron" }));
                }
                const bellIndicatorEnabled =
                    globalStore.get(getOverrideConfigAtom(this.blockId, "term:bellindicator")) ?? false;
                if (bellIndicatorEnabled) {
                    setBadge(this.blockId, { icon: "bell", color: "#fbbf24", priority: 1 });
                }
                return true;
            })
        );
        this.terminal.attachCustomKeyEventHandler((e: KeyboardEvent) => {
            if (!waveOptions.keydownHandler) {
                return true;
            }
            return waveOptions.keydownHandler(e);
        });
        this.terminal.attachCustomWheelEventHandler((e: WheelEvent) => this.handleCustomWheel(e));
        this.connectElem = connectElem;
        this.mainFileSubject = null;
        this.heldData = [];
        this.handleResize_debounced = debounce(50, this.handleResize.bind(this));
        this.repaintTerminal_debounced = debounce(50, this.repaintTerminal.bind(this));
        this.terminal.open(this.connectElem);
        this.registerRepaintHandlers();

        const dragoverHandler = (e: DragEvent) => {
            e.preventDefault();
            if (e.dataTransfer) {
                e.dataTransfer.dropEffect = "copy";
            }
        };
        const dropHandler = (e: DragEvent) => {
            e.preventDefault();
            if (!e.dataTransfer || e.dataTransfer.files.length === 0) {
                return;
            }
            const paths: string[] = [];
            for (let i = 0; i < e.dataTransfer.files.length; i++) {
                const file = e.dataTransfer.files[i];
                const filePath = getApi().getPathForFile(file);
                if (filePath) {
                    paths.push(quoteForPosixShell(filePath));
                }
            }
            if (paths.length > 0) {
                this.terminal.paste(paths.join(" ") + " ");
            }
        };
        this.connectElem.addEventListener("dragover", dragoverHandler);
        this.connectElem.addEventListener("drop", dropHandler);
        this.toDispose.push({
            dispose: () => {
                this.connectElem.removeEventListener("dragover", dragoverHandler);
                this.connectElem.removeEventListener("drop", dropHandler);
            },
        });
        this.handleResize();
        const pasteHandler = this.pasteHandler.bind(this);
        this.connectElem.addEventListener("paste", pasteHandler, true);
        this.toDispose.push({
            dispose: () => {
                this.connectElem.removeEventListener("paste", pasteHandler, true);
            },
        });
    }

    // 全屏 TUI（Pi Agent / Claude Code 等 alt-screen 应用）的滚轮转发。
    // 这类应用会开鼠标上报（?1000/?1002/?1003 + ?1006）并自己滚动内部对话。
    // xterm.js 默认每个 DOM wheel 事件只回发 1 个 SGR 滚轮报告 → Windows 一格滚轮只滚 1 行，
    // 手感像"滚不动"；这里按像素增量换算成多行（约 3 行/格）并累计小数部分，逐个回发 SGR 报告。
    // 普通缓冲（shell 历史）仍交给 xterm 自己做回滚滚动。
    handleCustomWheel(ev: WheelEvent): boolean {
        if (ev == null || ev.deltaY === 0) {
            return true;
        }
        if (this.terminal.buffer.active.type !== "alternate") {
            this.tuiWheelAccum = 0;
            return true;
        }
        const mode = this.terminal.modes.mouseTrackingMode;
        if (mode !== "vt200" && mode !== "drag" && mode !== "any") {
            return true;
        }
        if (!this.isSgrMouseEncoding()) {
            return true;
        }
        if (ev.ctrlKey || ev.altKey) {
            // 留给 xterm 原路径（Alt+滚轮 在 Pi 里是 5 倍加速）
            return true;
        }
        const rows = this.terminal.rows;
        const cols = this.terminal.cols;
        if (rows <= 0 || cols <= 0) {
            return true;
        }
        const rect = this.getTermScreenRect();
        const cellH = rect != null ? rect.height / rows : 18;
        const { steps, accum } = computeTuiWheelSteps(ev.deltaY, ev.deltaMode, rows, cellH, this.tuiWheelAccum);
        this.tuiWheelAccum = accum;
        if (steps === 0) {
            // 小数部分还在累计：吞掉这次事件，别让 xterm 再发一个报告
            return false;
        }
        const button = steps < 0 ? 64 : 65; // deltaY<0 = 向上滚
        let col = Math.max(1, Math.floor(cols / 2));
        let row = Math.max(1, Math.floor(rows / 2));
        if (rect != null && ev.clientX != 0 && ev.clientY != 0) {
            const cw = rect.width / cols;
            const ch = rect.height / rows;
            col = Math.min(cols, Math.max(1, Math.floor((ev.clientX - rect.left) / cw) + 1));
            row = Math.min(rows, Math.max(1, Math.floor((ev.clientY - rect.top) / ch) + 1));
        }
        const seq = `\x1b[<${button};${col};${row}M`;
        let payload = "";
        for (let i = 0; i < Math.abs(steps); i++) {
            payload += seq;
        }
        this.sendDataHandler?.(payload);
        this.multiInputCallback?.(payload);
        return false;
    }

    // SGR 编码（?1006h）：优先读 xterm 内部当前编码（快照恢复后也准确），否则用解析到的标记
    isSgrMouseEncoding(): boolean {
        const core = (this.terminal as any)._core;
        const enc = core?.coreMouseService?.activeEncoding;
        if (typeof enc === "string") {
            return enc === "SGR";
        }
        return this.sgrMouseEncoding;
    }

    getTermScreenRect(): DOMRect | null {
        const el = (this.terminal.element?.querySelector(".xterm-screen") as HTMLElement | null) ?? this.terminal.element;
        if (el == null || typeof el.getBoundingClientRect !== "function") {
            return null;
        }
        const rect = el.getBoundingClientRect();
        if (rect == null || rect.width <= 0 || rect.height <= 0) {
            return null;
        }
        return rect;
    }

    // 非活动标签只是一个被移出屏幕的 WebContentsView（见 emain-window.ts），
    // 回来时 Chromium 不会给渲染进程一个“需要重绘”的信号：xterm 的 WebGL 渲染器是脏行增量绘制，
    // 于是会停在离屏前那一帧（部分行空白/过期），直到 ResizeObserver 触发 resize 才全量重绘。
    // 这里监听三个“重新可见”的信号，主动做一次 fit + 全量 refresh。
    registerRepaintHandlers() {
        const repaint = () => this.repaintTerminal_debounced();
        const onVisibilityChange = () => {
            if (document.visibilityState === "visible") {
                repaint();
            }
        };
        const onTabActivated = () => {
            repaint();
        };
        document.addEventListener("visibilitychange", onVisibilityChange);
        window.addEventListener("focus", onTabActivated);
        window.addEventListener(TabActivatedEvent, onTabActivated);
        this.toDispose.push({
            dispose: () => {
                document.removeEventListener("visibilitychange", onVisibilityChange);
                window.removeEventListener("focus", onTabActivated);
                window.removeEventListener(TabActivatedEvent, onTabActivated);
            },
        });
    }

    repaintTerminal() {
        if (this.terminal == null) {
            return;
        }
        const rows = this.terminal.rows;
        if (rows <= 0) {
            return;
        }
        // 离屏期间窗口可能被调整过尺寸：先 fit（尺寸没变时 fit 是空操作）
        this.fitAddon.fit();
        if (this.terminal.rows <= 0) {
            return;
        }
        if (this.webglAddon != null) {
            // 纹理图集在离屏期间可能已经失效，清掉后 refresh 会重建
            try {
                const addon = this.webglAddon as unknown as { clearTextureAtlas?: () => void };
                addon.clearTextureAtlas?.();
            } catch (_) {
                /* nothing */
            }
        }
        this.terminal.refresh(0, this.terminal.rows - 1);
    }

    getZoneId(): string {
        return this.blockId;
    }

    setCursorStyle(cursorStyle: string) {
        this.terminal.options.cursorStyle = normalizeCursorStyle(cursorStyle);
    }

    setCursorBlink(cursorBlink: boolean) {
        this.terminal.options.cursorBlink = cursorBlink ?? false;
    }

    setTermRenderer(renderer: "webgl" | "dom") {
        if (renderer === "webgl") {
            if (this.webglAddon != null) {
                return;
            }
            if (!WebGLSupported) {
                renderer = "dom";
            }
        } else {
            if (this.webglAddon == null) {
                return;
            }
        }
        if (this.webglAddon != null) {
            this.webglContextLossDisposable?.dispose();
            this.webglContextLossDisposable = null;
            this.webglAddon.dispose();
            this.webglAddon = null;
            globalStore.set(this.webglEnabledAtom, false);
        }
        if (renderer === "webgl") {
            const addon = new WebglAddon();
            this.webglContextLossDisposable = addon.onContextLoss(() => {
                // 上下文丢失后切回 DOM 渲染器，此时 canvas 里的内容是旧的，必须全量重绘
                this.setTermRenderer("dom");
            });
            this.terminal.loadAddon(addon);
            this.webglAddon = addon;
            globalStore.set(this.webglEnabledAtom, true);
            if (!loggedWebGL) {
                console.log("loaded webgl!");
                loggedWebGL = true;
            }
        }
        if (this.repaintTerminal_debounced != null) {
            this.repaintTerminal_debounced();
        }
    }

    getTermRenderer(): "webgl" | "dom" {
        return this.webglAddon != null ? "webgl" : "dom";
    }

    isWebGlEnabled(): boolean {
        return this.webglAddon != null;
    }

    async initTerminal() {
        const copyOnSelectAtom = getSettingsKeyAtom("term:copyonselect");
        const trimTrailingWhitespaceAtom = getSettingsKeyAtom("term:trimtrailingwhitespace");
        this.toDispose.push(this.terminal.onData(this.handleTermData.bind(this)));
        this.toDispose.push(
            this.terminal.onSelectionChange(
                debounce(50, () => {
                    if (!globalStore.get(copyOnSelectAtom)) {
                        return;
                    }
                    // Don't copy-on-select when the search bar has focus — navigating
                    // search results changes the terminal selection programmatically.
                    const active = document.activeElement;
                    if (active != null && active.closest(".search-container") != null) {
                        return;
                    }
                    let selectedText = this.terminal.getSelection();
                    if (selectedText.length > 0) {
                        if (globalStore.get(trimTrailingWhitespaceAtom) !== false) {
                            selectedText = trimTerminalSelection(selectedText);
                        }
                        navigator.clipboard.writeText(selectedText);
                    }
                })
            )
        );
        if (this.onSearchResultsDidChange != null) {
            this.toDispose.push(this.searchAddon.onDidChangeResults(this.onSearchResultsDidChange.bind(this)));
        }

        this.mainFileSubject = getFileSubject(this.getZoneId(), this.termFileName);
        this.mainFileSubject.subscribe(this.handleNewFileSubjectData.bind(this));

        try {
            const rtInfo = await RpcApi.GetRTInfoCommand(TabRpcClient, {
                oref: WOS.makeORef("block", this.blockId),
            });
            let shellState: ShellIntegrationStatus = null;

            if (rtInfo && rtInfo["shell:integration"]) {
                shellState = rtInfo["shell:state"] as ShellIntegrationStatus;
                globalStore.set(this.shellIntegrationStatusAtom, shellState || null);
            } else {
                globalStore.set(this.shellIntegrationStatusAtom, null);
            }

            const lastCmd = rtInfo ? rtInfo["shell:lastcmd"] : null;
            const isCC = shellState === "running-command" && isClaudeCodeCommand(lastCmd);
            globalStore.set(this.lastCommandAtom, lastCmd || null);
            globalStore.set(this.claudeCodeActiveAtom, isCC);
        } catch (e) {
            console.log("Error loading runtime info:", e);
        }

        try {
            await this.loadInitialTerminalData();
        } finally {
            this.loaded = true;
        }
        this.runProcessIdleTimeout();
    }

    dispose() {
        this.promptMarkers.forEach((marker) => {
            try {
                marker.dispose();
            } catch (_) {
                /* nothing */
            }
        });
        this.promptMarkers = [];
        this.webglContextLossDisposable?.dispose();
        this.webglContextLossDisposable = null;
        this.repaintTerminal_debounced?.cancel();
        this.terminal.dispose();
        this.toDispose.forEach((d) => {
            try {
                d.dispose();
            } catch (_) {
                /* nothing */
            }
        });
        this.mainFileSubject.release();
    }

    // 主会话不带 sessionid（保持旧协议不变），附加会话带上
    getSessionRpcData(): { sessionid?: string } {
        if (this.sessionId == "" || this.sessionId == MainSessionId) {
            return {};
        }
        return { sessionid: this.sessionId };
    }

    handleTermData(data: string) {
        if (!this.loaded) {
            return;
        }

        this.sendDataHandler?.(data);
        this.multiInputCallback?.(data);
    }

    addFocusListener(focusFn: () => void) {
        this.terminal.textarea.addEventListener("focus", focusFn);
    }

    handleNewFileSubjectData(msg: WSFileEventData) {
        if (msg.fileop == "truncate") {
            this.terminal.clear();
            this.heldData = [];
        } else if (msg.fileop == "append") {
            const decodedData = base64ToArray(msg.data64);
            if (this.loaded) {
                this.doTerminalWrite(decodedData, null);
            } else {
                this.heldData.push(decodedData);
            }
        } else {
            console.log("bad fileop for terminal", msg);
            return;
        }
    }

    doTerminalWrite(data: string | Uint8Array, setPtyOffset?: number): Promise<void> {
        if (isDev() && this.loaded) {
            const dataStr = data instanceof Uint8Array ? new TextDecoder().decode(data) : data;
            this.recentWrites.push({ idx: this.recentWritesCounter++, ts: Date.now(), data: dataStr });
            if (this.recentWrites.length > 50) {
                this.recentWrites.shift();
            }
        }
        let resolve: () => void = null;
        const prtn = new Promise<void>((presolve, _) => {
            resolve = presolve;
        });
        this.terminal.write(data, () => {
            if (setPtyOffset != null) {
                this.ptyOffset = setPtyOffset;
            } else {
                this.ptyOffset += data.length;
                this.dataBytesProcessed += data.length;
            }
            this.lastUpdated = Date.now();
            resolve();
        });
        return prtn;
    }

    async loadInitialTerminalData(): Promise<void> {
        const startTs = Date.now();
        const zoneId = this.getZoneId();
        const { data: cacheData, fileInfo: cacheFile } = this.termCacheFileName
            ? await fetchWaveFile(zoneId, this.termCacheFileName)
            : ({ data: null, fileInfo: null } as { data: Uint8Array; fileInfo: FileInfo });
        let ptyOffset = 0;
        if (cacheFile != null) {
            ptyOffset = cacheFile.meta["ptyoffset"] ?? 0;
            if (cacheData.byteLength > 0) {
                const curTermSize: TermSize = { rows: this.terminal.rows, cols: this.terminal.cols };
                const fileTermSize: TermSize = cacheFile.meta["termsize"];
                let didResize = false;
                if (
                    fileTermSize != null &&
                    (fileTermSize.rows != curTermSize.rows || fileTermSize.cols != curTermSize.cols)
                ) {
                    console.log("terminal restore size mismatch, temp resize", fileTermSize, curTermSize);
                    this.terminal.resize(fileTermSize.cols, fileTermSize.rows);
                    didResize = true;
                }
                // 快照必须写完再恢复尺寸：xterm.write 是异步分块解析的，
                // 边写边 resize 会把备用屏内容按错误宽度重排。
                await this.doTerminalWrite(cacheData, ptyOffset);
                if (didResize) {
                    this.terminal.resize(curTermSize.cols, curTermSize.rows);
                }
            }
        }
        const { data: mainData, fileInfo: mainFile } = await fetchWaveFile(zoneId, this.termFileName, ptyOffset);
        const maxSize = mainFile?.opts?.maxsize ?? 0;
        const dataStart = mainFile?.opts?.circular && maxSize > 0 ? Math.max(0, mainFile.size - maxSize) : 0;
        if (mainFile != null && dataStart > ptyOffset) {
            // 环形原始文件已经绕过了快照点：中间一段字节丢了，能从快照 + 最新字节恢复多少算多少
            console.warn(
                `[termwrap] raw term file truncated, snapshot offset:${ptyOffset} data start:${dataStart}`
            );
        }
        console.log(
            `terminal loaded cachefile:${cacheData?.byteLength ?? 0} main:${mainData?.byteLength ?? 0} bytes, ${Date.now() - startTs}ms`
        );
        if (mainFile != null) {
            await this.doTerminalWrite(mainData, null);
        }
    }

    async resyncController(reason: string) {
        dlog("resync controller", this.blockId, reason);
        const rtOpts: RuntimeOpts = { termsize: { rows: this.terminal.rows, cols: this.terminal.cols } };
        try {
            await RpcApi.ControllerResyncCommand(TabRpcClient, {
                tabid: this.tabId,
                blockid: this.blockId,
                rtopts: rtOpts,
                ...this.getSessionRpcData(),
            });
        } catch (e) {
            console.log(`error controller resync (${reason})`, this.blockId, e);
        }
    }

    handleResize() {
        const oldRows = this.terminal.rows;
        const oldCols = this.terminal.cols;
        this.fitAddon.fit();
        if (oldRows !== this.terminal.rows || oldCols !== this.terminal.cols) {
            const termSize: TermSize = { rows: this.terminal.rows, cols: this.terminal.cols };
            console.log(
                "[termwrap] resize",
                `${oldRows}x${oldCols}`,
                "->",
                `${this.terminal.rows}x${this.terminal.cols}`
            );
            RpcApi.ControllerInputCommand(TabRpcClient, {
                blockid: this.blockId,
                termsize: termSize,
                ...this.getSessionRpcData(),
            });
        }
        dlog("resize", `${this.terminal.rows}x${this.terminal.cols}`, `${oldRows}x${oldCols}`, this.hasResized);
        if (!this.hasResized) {
            this.hasResized = true;
            this.resyncController("initial resize");
        }
    }

    processAndCacheData() {
        if (this.dataBytesProcessed < MinDataProcessedForCache) {
            return;
        }
        const serializedOutput = this.serializeAddon.serialize();
        const termSize: TermSize = { rows: this.terminal.rows, cols: this.terminal.cols };
        console.log("idle timeout term", this.dataBytesProcessed, serializedOutput.length, termSize);
        // 每个会话一份快照（含 alt-screen 状态）；恢复时 = 快照 + 快照之后的原始字节
        if (this.termCacheFileName) {
            fireAndForget(() =>
                services.BlockService.SaveTerminalState(
                    this.blockId,
                    this.sessionId,
                    serializedOutput,
                    "full",
                    this.ptyOffset,
                    termSize
                )
            );
        }
        this.dataBytesProcessed = 0;
    }

    runProcessIdleTimeout() {
        setTimeout(() => {
            window.requestIdleCallback(() => {
                this.processAndCacheData();
                this.runProcessIdleTimeout();
            });
        }, 5000);
    }

    async pasteHandler(e?: ClipboardEvent): Promise<void> {
        this.pasteActive = true;
        e?.preventDefault();
        e?.stopPropagation();

        try {
            const clipboardData = await extractAllClipboardData(e);
            let firstImage = true;
            for (const data of clipboardData) {
                if (data.image && SupportsImageInput) {
                    if (!firstImage) {
                        await new Promise((r) => setTimeout(r, 150));
                    }
                    const tempPath = await createTempFileFromBlob(data.image);
                    this.terminal.paste(tempPath + " ");
                    firstImage = false;
                }
                if (data.text) {
                    this.terminal.paste(data.text);
                }
            }
        } catch (err) {
            console.error("Paste error:", err);
        } finally {
            setTimeout(() => {
                this.pasteActive = false;
            }, 30);
        }
    }

    getScrollbackContent(): string {
        if (!this.terminal) {
            return "";
        }
        const buffer = this.terminal.buffer.active;
        const lines = bufferLinesToText(buffer, 0, buffer.length);
        return lines.join("\n");
    }
}
