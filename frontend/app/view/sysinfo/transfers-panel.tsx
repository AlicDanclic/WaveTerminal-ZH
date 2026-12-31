// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

import { TransferGauge } from "@/app/element/transfer-gauge";
import { getApi } from "@/app/store/global";
import {
    backendCancelTransfer,
    backendClearTransfers,
    backendPauseTransfer,
    backendRemoveTransfer,
    backendResumeTransfer,
    backendRetryTransfer,
    cancelTransfer,
    clearFinishedTransfers,
    formatTransferSpeed,
    removeTransfer,
    TransferItem,
    transfersAtom,
} from "@/app/store/transfers";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { t } from "@/i18n/i18n";
import { fireAndForget } from "@/util/util";
import clsx from "clsx";
import * as jotai from "jotai";
import * as React from "react";

// sysinfo 里的「传输中心」面板：对齐 Xterminal 的任务列表/筛选/操作

function formatBytesShort(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) {
        return "0B";
    }
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let idx = 0;
    while (value >= 1024 && idx < units.length - 1) {
        value /= 1024;
        idx++;
    }
    return `${value.toFixed(value >= 100 || idx === 0 ? 0 : 1)}${units[idx]}`;
}

function formatEta(seconds: number | undefined): string {
    if (!Number.isFinite(seconds) || seconds <= 0) {
        return "";
    }
    const s = Math.round(seconds);
    if (s < 60) {
        return `${s}s`;
    }
    if (s < 3600) {
        return `${Math.floor(s / 60)}m ${s % 60}s`;
    }
    return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function isActiveState(state: TransferItem["state"]): boolean {
    return state === "waiting" || state === "running" || state === "paused";
}

function stateText(item: TransferItem): string {
    switch (item.state) {
        case "waiting":
            return t("Waiting");
        case "paused":
            return t("Paused");
        case "done":
            return t("Completed");
        case "failed":
            return item.kind === "upload" ? t("Upload Failed") : t("Download Failed");
        case "canceled":
            return t("Canceled");
        default:
            return item.kind === "upload" ? t("Uploading") : t("Downloading");
    }
}

type FilterKind = "all" | "download" | "upload" | "active" | "done";

function matchesFilter(item: TransferItem, filter: FilterKind): boolean {
    switch (filter) {
        case "download":
            return item.kind === "download";
        case "upload":
            return item.kind === "upload";
        case "active":
            return isActiveState(item.state);
        case "done":
            return !isActiveState(item.state);
        default:
            return true;
    }
}

function runAction(fn: () => Promise<void> | void): void {
    fireAndForget(async () => {
        try {
            await fn();
        } catch (e) {
            console.error("transfer action failed", e);
        }
    });
}

function ActionButton({ label, onClick }: { label: string; onClick: () => void }): React.ReactElement {
    return (
        <button
            className="shrink-0 rounded px-2 py-0.5 text-[11px] cursor-pointer"
            style={{ border: "1px solid var(--border-color)", color: "var(--secondary-text-color)" }}
            onClick={onClick}
        >
            {label}
        </button>
    );
}

function TransferRow({ item }: { item: TransferItem }): React.ReactElement {
    const total = item.total > 0 ? item.total : 0;
    const pct = total > 0 ? Math.min(100, Math.round((item.loaded / total) * 100)) : null;
    const running = item.state === "running";
    const waiting = item.state === "waiting";
    const paused = item.state === "paused";
    const failed = item.state === "failed";
    const done = item.state === "done";
    const speed = formatTransferSpeed(item.speed);
    const computedEta =
        item.eta ?? (total > item.loaded && item.speed > 0 ? Math.round((total - item.loaded) / item.speed) : 0);
    const eta = running || paused ? formatEta(computedEta) : "";
    const filesInfo =
        item.filesTotal && item.filesTotal > 0 ? ` · ${item.filesDone ?? 0}/${item.filesTotal}` : "";
    const pathText = item.destPath || item.sourcePath || "";

    const handleCancel = () => {
        if (item.kind === "download" && item.backend) {
            runAction(() => backendCancelTransfer(TabRpcClient, item.id));
        } else {
            cancelTransfer(item.id);
        }
    };
    const handlePause = () => runAction(() => backendPauseTransfer(TabRpcClient, item.id));
    const handleResume = () => runAction(() => backendResumeTransfer(TabRpcClient, item.id));
    const handleRetry = () => runAction(() => backendRetryTransfer(TabRpcClient, item.id));
    const handleRemove = () => {
        if (item.kind === "download" && item.backend) {
            runAction(() => backendRemoveTransfer(TabRpcClient, item.id));
        } else {
            removeTransfer(item.id);
        }
    };
    const handleOpenFolder = () => {
        if (!item.destPath) {
            return;
        }
        if (item.itemKind === "dir") {
            getApi().openNativePath(item.destPath);
        } else {
            getApi().showItemInFolder(item.destPath);
        }
    };

    return (
        <div
            className={clsx("flex items-center gap-2 rounded-md px-2 py-1.5", {
                "bg-black/20": running,
            })}
            style={{ border: "1px solid var(--border-color)" }}
        >
            <TransferGauge
                percent={done ? 100 : failed ? 0 : pct}
                size={40}
                strokeWidth={4}
                done={done}
                failed={failed}
                label={item.kind === "upload" ? t("Upload") : t("Download")}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
                <span className="truncate text-[12px]" style={{ color: "var(--main-text-color)" }} title={item.name}>
                    {item.name}
                </span>
                {pathText && (
                    <span
                        className="truncate text-[10px]"
                        style={{ color: "var(--secondary-text-color)" }}
                        title={pathText}
                    >
                        {pathText}
                    </span>
                )}
                <span className="text-[10px] tabular-nums" style={{ color: "var(--secondary-text-color)" }}>
                    {`${formatBytesShort(item.loaded)}${total > 0 ? " / " + formatBytesShort(total) : ""}${filesInfo}`}
                    {speed && (running || paused) ? ` · ${speed}` : ""}
                    {eta ? ` · ${t("ETA")} ${eta}` : ""}
                    {` · ${stateText(item)}`}
                </span>
                {item.error && (
                    <span
                        className="truncate text-[10px]"
                        style={{ color: "var(--error-color, #e55)" }}
                        title={item.error}
                    >
                        {item.error}
                    </span>
                )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1">
                {running && item.kind === "download" && item.backend && (
                    <ActionButton label={t("Pause")} onClick={handlePause} />
                )}
                {paused && <ActionButton label={t("Resume")} onClick={handleResume} />}
                {(running || waiting || paused) && <ActionButton label={t("Cancel")} onClick={handleCancel} />}
                {failed && item.backend && <ActionButton label={t("Retry")} onClick={handleRetry} />}
                {done && item.kind === "download" && item.destPath && (
                    <ActionButton label={t("Open Folder")} onClick={handleOpenFolder} />
                )}
                {!isActiveState(item.state) && <ActionButton label={t("Remove")} onClick={handleRemove} />}
            </div>
        </div>
    );
}

export function TransfersPanel(): React.ReactElement {
    const transfers = jotai.useAtomValue(transfersAtom);
    const [filter, setFilter] = React.useState<FilterKind>("all");
    const active = transfers.filter((item) => isActiveState(item.state));
    const filtered = transfers.filter((item) => matchesFilter(item, filter));
    const filteredActive = filtered.filter((item) => isActiveState(item.state));
    const filteredFinished = filtered
        .filter((item) => !isActiveState(item.state))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    const hasFinished = transfers.some((item) => !isActiveState(item.state));

    const filters: { id: FilterKind; label: string }[] = [
        { id: "all", label: t("All") },
        { id: "download", label: t("Download") },
        { id: "upload", label: t("Upload") },
        { id: "active", label: t("Active") },
        { id: "done", label: t("Completed") },
    ];

    return (
        <div className="flex flex-col gap-2 p-2 overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
                <span className="text-[12px]" style={{ color: "var(--main-text-color)" }}>
                    {t("Transfer Center")}
                    {active.length > 0 ? ` (${active.length})` : ""}
                </span>
                <div className="flex items-center gap-1">
                    {hasFinished && (
                        <button
                            className="rounded px-2 py-0.5 text-[11px] cursor-pointer"
                            style={{ border: "1px solid var(--border-color)", color: "var(--secondary-text-color)" }}
                            onClick={() =>
                                runAction(async () => {
                                    await backendClearTransfers(TabRpcClient, false);
                                    clearFinishedTransfers();
                                })
                            }
                        >
                            {t("Clear finished")}
                        </button>
                    )}
                    {transfers.length > 0 && (
                        <button
                            className="rounded px-2 py-0.5 text-[11px] cursor-pointer"
                            style={{ border: "1px solid var(--border-color)", color: "var(--secondary-text-color)" }}
                            onClick={() =>
                                runAction(async () => {
                                    for (const item of transfers) {
                                        if (!item.backend && isActiveState(item.state)) {
                                            cancelTransfer(item.id);
                                        }
                                    }
                                    await backendClearTransfers(TabRpcClient, true);
                                    clearFinishedTransfers();
                                })
                            }
                        >
                            {t("Clear all")}
                        </button>
                    )}
                </div>
            </div>
            <div className="flex flex-wrap items-center gap-1">
                {filters.map((f) => (
                    <button
                        key={f.id}
                        className="rounded px-2 py-0.5 text-[11px] cursor-pointer"
                        style={{
                            border: "1px solid var(--border-color)",
                            color: filter === f.id ? "var(--main-text-color)" : "var(--secondary-text-color)",
                            background: filter === f.id ? "var(--hover-bg-color, rgba(255,255,255,0.08))" : "transparent",
                        }}
                        onClick={() => setFilter(f.id)}
                    >
                        {f.label}
                    </button>
                ))}
            </div>
            {filtered.length === 0 && (
                <div className="py-6 text-center text-[11px]" style={{ color: "var(--secondary-text-color)" }}>
                    {t("No transfers yet")}
                </div>
            )}
            {filteredActive.length > 0 && (
                <div className="flex flex-col gap-1">
                    {filteredActive.map((item) => (
                        <TransferRow key={item.id} item={item} />
                    ))}
                </div>
            )}
            {filteredFinished.length > 0 && (
                <div className="flex flex-col gap-1">
                    {filteredFinished.map((item) => (
                        <TransferRow key={item.id} item={item} />
                    ))}
                </div>
            )}
        </div>
    );
}
