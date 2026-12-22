// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { TransferGauge } from "@/app/element/transfer-gauge";
import {
    cancelTransfer,
    clearFinishedTransfers,
    formatTransferSpeed,
    TransferItem,
    transfersAtom,
} from "@/app/store/transfers";
import { t } from "@/i18n/i18n";
import clsx from "clsx";
import * as jotai from "jotai";
import * as React from "react";

// sysinfo 里的「传输中心」面板：上传/下载统一列表 + 表盘 + 速度 + 取消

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

function stateText(item: TransferItem): string {
    switch (item.state) {
        case "done":
            return t("Completed");
        case "failed":
            return t("Download Failed");
        case "canceled":
            return t("Canceled");
        default:
            return item.kind === "upload" ? t("Uploading") : t("Downloading");
    }
}

function TransferRow({ item }: { item: TransferItem }): React.ReactElement {
    const total = item.total > 0 ? item.total : 0;
    const pct = total > 0 ? Math.min(100, Math.round((item.loaded / total) * 100)) : null;
    const running = item.state === "running";
    const failed = item.state === "failed";
    const done = item.state === "done";
    const speed = formatTransferSpeed(item.speed);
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
                <span className="text-[10px] tabular-nums" style={{ color: "var(--secondary-text-color)" }}>
                    {`${formatBytesShort(item.loaded)}${total > 0 ? " / " + formatBytesShort(total) : ""}`}
                    {speed && running ? ` · ${speed}` : ""}
                    {` · ${stateText(item)}`}
                </span>
            </div>
            {running && (
                <button
                    className="shrink-0 rounded px-2 py-0.5 text-[11px] cursor-pointer"
                    style={{ border: "1px solid var(--border-color)", color: "var(--secondary-text-color)" }}
                    onClick={() => cancelTransfer(item.id)}
                >
                    {t("Cancel")}
                </button>
            )}
        </div>
    );
}

export function TransfersPanel(): React.ReactElement {
    const transfers = jotai.useAtomValue(transfersAtom);
    const running = transfers.filter((item) => item.state === "running");
    const finished = transfers
        .filter((item) => item.state !== "running")
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 8);

    return (
        <div className="flex flex-col gap-2 p-2 overflow-y-auto">
            <div className="flex items-center justify-between">
                <span className="text-[12px]" style={{ color: "var(--main-text-color)" }}>
                    {t("Transfer Center")}
                </span>
                {finished.length > 0 && (
                    <button
                        className="rounded px-2 py-0.5 text-[11px] cursor-pointer"
                        style={{ border: "1px solid var(--border-color)", color: "var(--secondary-text-color)" }}
                        onClick={() => clearFinishedTransfers()}
                    >
                        {t("Clear finished")}
                    </button>
                )}
            </div>
            {running.length === 0 && finished.length === 0 && (
                <div className="py-6 text-center text-[11px]" style={{ color: "var(--secondary-text-color)" }}>
                    {t("No transfers yet")}
                </div>
            )}
            {running.length > 0 && (
                <div className="flex flex-col gap-1">
                    {running.map((item) => (
                        <TransferRow key={item.id} item={item} />
                    ))}
                </div>
            )}
            {finished.length > 0 && (
                <div className="flex flex-col gap-1">
                    {finished.map((item) => (
                        <TransferRow key={item.id} item={item} />
                    ))}
                </div>
            )}
        </div>
    );
}
