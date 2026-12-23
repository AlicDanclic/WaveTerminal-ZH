// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { app, BrowserWindow, dialog, ipcMain } from "electron";
import path from "path";
import { focusedWaveWindow, getAllWaveWindows } from "./emain-window";

// 下载处理
// ---------------------------------------------------------------------------
// 之前整个主进程没有注册任何 `will-download` 监听：
//   * 下载走 Chromium 默认流程，保存对话框父窗口取不到（Wave 的渲染进程是 WebContentsView 子视图），
//     主进程也没有任何日志，下载失败时表现为「文件是空的 / 内容是坏的」，完全无法排查。
// 这里显式设置保存路径、记录状态与字节数，把失败原因暴露出来。
// 每个 Session 只注册一次（defaultSession 与各 tab view 的 session 都要覆盖）。

const configuredSessions = new WeakSet<Electron.Session>();

// 正在下载的任务（供渲染进程取消）
const activeDownloads = new Map<string, Electron.DownloadItem>();

ipcMain.on("cancel-download", (_event, downloadId: string) => {
    const item = activeDownloads.get(downloadId);
    if (item == null) {
        return;
    }
    try {
        item.cancel();
        console.log("download: cancelled by user", downloadId);
    } catch (e) {
        console.log("download: cancel failed", e);
    }
});

function getDefaultSaveDir(): string {
    try {
        return app.getPath("downloads");
    } catch {
        return app.getPath("home");
    }
}

export function configureDownloadHandling(sess: Electron.Session): void {
    if (sess == null || configuredSessions.has(sess)) {
        return;
    }
    configuredSessions.add(sess);
    sess.on("will-download", (event, item, webContents) => {
        const fileName = item.getFilename() || "download";
        const defaultPath = path.join(getDefaultSaveDir(), fileName);
        const ownerWin =
            BrowserWindow.fromWebContents(webContents) ?? focusedWaveWindow ?? getAllWaveWindows()[0] ?? null;
        console.log("download: will-download", item.getURL(), "suggested:", fileName);
        let savePath: string;
        try {
            const opts: Electron.SaveDialogOptions = { defaultPath };
            if (process.env.WAVETERM_AUTOSAVE_DOWNLOAD === "1") {
                // 自动化测试/无人值守场景：跳过保存对话框，直接存到下载目录
                savePath = defaultPath;
            } else {
                savePath = ownerWin ? dialog.showSaveDialogSync(ownerWin, opts) : dialog.showSaveDialogSync(opts);
            }
        } catch (e) {
            console.log("download: save dialog failed", e);
            item.cancel();
            return;
        }
        if (!savePath) {
            console.log("download: cancelled by user", item.getURL());
            item.cancel();
            return;
        }
        item.setSavePath(savePath);
        const downloadId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
        activeDownloads.set(downloadId, item);
        const sendProgress = (state: string) => {
            if (webContents == null || webContents.isDestroyed()) {
                return;
            }
            const evt: DownloadProgressEvent = {
                id: downloadId,
                filename: fileName,
                received: item.getReceivedBytes(),
                total: item.getTotalBytes(),
                state,
            };
            webContents.send("download-progress", evt);
        };
        sendProgress("started");

        // 大文件下载常见失败是网络瞬断 / 服务端断流（state=interrupted）。
        // Chromium 本身支持断点续传，只要 canResume() 就自动重试几次，避免“几十 MB 白下”。
        const maxResumeAttempts = 5;
        let resumeAttempts = 0;
        const tryResume = (reason: string): void => {
            if (resumeAttempts >= maxResumeAttempts) {
                console.log("download: giving up resume after", resumeAttempts, "attempts", reason);
                return;
            }
            if (!item.canResume()) {
                console.log("download: interrupted and not resumable (server may not support Range)", reason);
                return;
            }
            resumeAttempts++;
            const delay = 1000 * resumeAttempts;
            console.log(
                "download: resume attempt",
                resumeAttempts,
                "in",
                delay + "ms",
                "received=",
                item.getReceivedBytes(),
                "reason=",
                reason
            );
            setTimeout(() => {
                try {
                    item.resume();
                } catch (e) {
                    console.log("download: resume failed", e);
                }
            }, delay);
        };

        item.on("updated", (_evt, state) => {
            sendProgress(state);
            if (state === "interrupted") {
                console.log("download: interrupted", savePath, item.getReceivedBytes(), "of", item.getTotalBytes());
                // updated 里的 interrupted 之后通常还会来 done，先在这里尝试续传
                tryResume("updated");
            }
        });
        item.on("done", (_evt, state) => {
            if (state === "interrupted") {
                // done 之后仍可 resume（Electron/Chromium 语义），续传期间不要从 activeDownloads 移除
                tryResume("done");
            }
            activeDownloads.delete(downloadId);
            const total = item.getTotalBytes();
            const received = item.getReceivedBytes();
            sendProgress(state === "completed" ? "completed" : "failed");
            if (state === "completed") {
                console.log("download: completed", savePath, received, "bytes");
                return;
            }
            // 关键信息：completed 之外的状态 + 实际收到的字节数，直接对应「空文件 / 坏文件」
            console.log(
                "download: failed state=",
                state,
                "url=",
                item.getURL(),
                "path=",
                savePath,
                "received=",
                received,
                "total=",
                total
            );
        });
    });
}
