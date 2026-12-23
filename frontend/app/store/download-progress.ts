// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { registerTransferCancelHandler, upsertTransfer } from "./transfers";

// 下载进度只进「传输中心」（📊 系统面板），不再弹右下角浮层。
// 主进程 will-download 把进度发到发起下载的那个标签页渲染进程，所以每个标签页都要注册一次。

const StateMap: Record<string, "running" | "done" | "failed" | "canceled"> = {
    started: "running",
    progressing: "running",
    completed: "done",
    failed: "failed",
    interrupted: "failed",
    canceled: "canceled",
};

let initialized = false;

export function initDownloadProgressTracking(): void {
    if (initialized) {
        return;
    }
    const api = (window as any).api;
    if (typeof api?.onDownloadProgress !== "function") {
        return;
    }
    initialized = true;
    api.onDownloadProgress((evt: DownloadProgressEvent) => {
        if (evt == null) {
            return;
        }
        upsertTransfer({
            id: evt.id,
            kind: "download",
            name: evt.filename,
            loaded: evt.received,
            total: evt.total,
            state: StateMap[evt.state] ?? "running",
        });
        if (evt.state === "started") {
            registerTransferCancelHandler(evt.id, () => {
                (window as any).api?.cancelDownload?.(evt.id);
            });
        }
    });
}
