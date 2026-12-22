// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import * as jotai from "jotai";
import { globalStore } from "./jotaiStore";

// 传输中心的数据层：上传 + 下载进度都收敛到这里（sysinfo 的「传输中心」面板读取）

export type TransferKind = "upload" | "download";
export type TransferState = "running" | "done" | "failed" | "canceled";

export type TransferItem = {
    id: string;
    kind: TransferKind;
    name: string;
    loaded: number;
    total: number; // 0 = 未知
    state: TransferState;
    startedAt: number;
    updatedAt: number;
    speed: number; // bytes/sec
    error?: string;
};

const MaxFinished = 20;

export const transfersAtom = jotai.atom<TransferItem[]>([]);

// 速度采样（每条传输最近一次的数据点）
const speedSamples = new Map<string, { loaded: number; ts: number; speed: number }>();

// 取消回调（上传由前端循环检查，下载由主进程 cancel）
const cancelHandlers = new Map<string, () => void>();

export function registerTransferCancelHandler(id: string, fn: () => void): void {
    cancelHandlers.set(id, fn);
}

export function unregisterTransferCancelHandler(id: string): void {
    cancelHandlers.delete(id);
}

export function cancelTransfer(id: string): void {
    const handler = cancelHandlers.get(id);
    if (handler) {
        try {
            handler();
        } catch (e) {
            console.log("transfer cancel handler error", e);
        }
    }
    upsertTransfer({ id, state: "canceled" });
}

function computeSpeed(id: string, loaded: number, now: number): number {
    const prev = speedSamples.get(id);
    let speed = 0;
    if (prev != null) {
        const dt = (now - prev.ts) / 1000;
        if (dt > 0.05) {
            const inst = Math.max(0, loaded - prev.loaded) / dt;
            // 指数平滑，避免数字跳动
            speed = prev.speed > 0 ? prev.speed * 0.65 + inst * 0.35 : inst;
        } else {
            speed = prev.speed;
        }
    }
    speedSamples.set(id, { loaded, ts: now, speed });
    return Math.round(speed);
}

export function upsertTransfer(patch: Partial<TransferItem> & { id: string }): void {
    const now = Date.now();
    globalStore.set(transfersAtom, (prev) => {
        const idx = prev.findIndex((item) => item.id === patch.id);
        if (idx < 0) {
            const item: TransferItem = {
                id: patch.id,
                kind: patch.kind ?? "download",
                name: patch.name ?? "",
                loaded: patch.loaded ?? 0,
                total: patch.total ?? 0,
                state: patch.state ?? "running",
                startedAt: patch.startedAt ?? now,
                updatedAt: now,
                speed: 0,
                error: patch.error,
            };
            if (item.state === "running") {
                item.speed = computeSpeed(item.id, item.loaded, now);
            }
            return [...prev, item].slice(-100);
        }
        const next = [...prev];
        const item: TransferItem = { ...next[idx], ...patch, updatedAt: now };
        if (item.state === "running") {
            item.speed = computeSpeed(item.id, item.loaded, now);
        } else {
            item.speed = 0;
            speedSamples.delete(item.id);
            cancelHandlers.delete(item.id);
        }
        next[idx] = item;
        // 已结束的只保留最近 MaxFinished 条
        const finished = next.filter((it) => it.state !== "running");
        if (finished.length > MaxFinished) {
            const dropIds = new Set(
                finished
                    .sort((a, b) => a.updatedAt - b.updatedAt)
                    .slice(0, finished.length - MaxFinished)
                    .map((it) => it.id)
            );
            return next.filter((it) => !dropIds.has(it.id));
        }
        return next;
    });
}

export function clearFinishedTransfers(): void {
    globalStore.set(transfersAtom, (prev) => prev.filter((item) => item.state === "running"));
}

export function formatTransferSpeed(speed: number): string {
    if (!Number.isFinite(speed) || speed <= 0) {
        return "";
    }
    const units = ["B/s", "KB/s", "MB/s", "GB/s"];
    let value = speed;
    let idx = 0;
    while (value >= 1024 && idx < units.length - 1) {
        value /= 1024;
        idx++;
    }
    return `${value.toFixed(value >= 100 || idx === 0 ? 0 : 1)}${units[idx]}`;
}
