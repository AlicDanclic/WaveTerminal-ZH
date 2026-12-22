// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { TransferGauge } from "@/app/element/transfer-gauge";
import { cancelTransfer, registerTransferCancelHandler, upsertTransfer } from "@/app/store/transfers";
import { t } from "@/i18n/i18n";
import * as React from "react";

// 下载进度浮层：主进程 will-download 的进度通过 IPC 送进来，这里在右下角显示
// 上传进度由预览目录自己在块内显示，这里只管下载（含打包下载文件夹）。

const ItemsToShow = 4;
const DoneHideMs = 4000;

type TransferItem = DownloadProgressEvent & {
    updatedAt: number;
};

function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) {
        return "0";
    }
    const units = ["B", "KB", "MB", "GB"];
    let idx = 0;
    let value = bytes;
    while (value >= 1024 && idx < units.length - 1) {
        value /= 1024;
        idx++;
    }
    return `${value.toFixed(value >= 100 || idx === 0 ? 0 : 1)}${units[idx]}`;
}

export function DownloadProgressOverlay(): React.ReactElement {
    const [items, setItems] = React.useState<TransferItem[]>([]);

    React.useEffect(() => {
        const api = (window as any).api;
        if (typeof api?.onDownloadProgress !== "function") {
            return;
        }
        api.onDownloadProgress((evt: DownloadProgressEvent) => {
            if (evt == null) {
                return;
            }
            const stateMap: Record<string, "running" | "done" | "failed" | "canceled"> = {
                started: "running",
                progressing: "running",
                completed: "done",
                failed: "failed",
                interrupted: "failed",
                canceled: "canceled",
            };
            upsertTransfer({
                id: evt.id,
                kind: "download",
                name: evt.filename,
                loaded: evt.received,
                total: evt.total,
                state: stateMap[evt.state] ?? "running",
            });
            if (evt.state === "started") {
                registerTransferCancelHandler(evt.id, () => {
                    (window as any).api?.cancelDownload?.(evt.id);
                });
            }
            setItems((prev) => {
                const now = Date.now();
                const existing = prev.findIndex((item) => item.id === evt.id);
                const entry: TransferItem = { ...evt, updatedAt: now };
                if (existing < 0) {
                    return [...prev, entry].slice(-ItemsToShow);
                }
                const next = [...prev];
                next[existing] = entry;
                return next;
            });
        });
    }, []);

    React.useEffect(() => {
        if (items.length === 0) {
            return;
        }
        const timer = setInterval(() => {
            setItems((prev) => {
                const now = Date.now();
                const keep = prev.filter((item) => {
                    if (item.state === "completed" || item.state === "failed") {
                        return now - item.updatedAt < DoneHideMs;
                    }
                    return true;
                });
                return keep.length === prev.length ? prev : keep;
            });
        }, 500);
        return () => clearInterval(timer);
    }, [items.length]);

    if (items.length === 0) {
        return null;
    }

    return (
        <div className="fixed bottom-2 right-2 z-[60] flex flex-col gap-1 select-none">
            {items.map((item) => {
                const total = item.total > 0 ? item.total : 0;
                const pct = total > 0 ? Math.min(100, Math.round((item.received / total) * 100)) : null;
                const failed = item.state === "failed" || item.state === "interrupted";
                const done = item.state === "completed";
                return (
                    <div
                        key={item.id}
                        className="flex items-center gap-2 rounded-md border border-border bg-black/70 px-2 py-1.5 text-[11px] text-secondary backdrop-blur"
                        style={{ width: 236 }}
                    >
                        <TransferGauge
                            percent={done ? 100 : failed ? 0 : pct}
                            size={46}
                            failed={failed}
                            done={done}
                            label={done ? t("Completed") : failed ? t("Download Failed") : t("Downloading")}
                        />
                        <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
                            <span className="truncate" title={item.filename} style={{ color: "var(--main-text-color)" }}>
                                {item.filename}
                            </span>
                            <span className="tabular-nums" style={{ color: "var(--secondary-text-color)" }}>
                                {failed
                                    ? `${formatBytes(item.received)} / ${formatBytes(item.total)}`
                                    : `${formatBytes(item.received)}${item.total > 0 ? " / " + formatBytes(item.total) : ""}`}
                            </span>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
