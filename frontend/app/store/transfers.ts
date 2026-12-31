// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

import * as jotai from "jotai";
import { RpcApi } from "./wshclientapi";
import type { WshClient } from "./wshclient";
import { waveEventSubscribeSingle } from "./wps";
import { globalStore } from "./jotaiStore";

// 传输中心的数据层：
//  - 下载任务由 Go 后端传输引擎管理，通过 RPC + WPS "transfer" 事件同步
//  - 上传任务仍由前端分块循环上报（走同一套 UI 数据）

export type TransferKind = "upload" | "download";
export type TransferState = "waiting" | "running" | "paused" | "done" | "failed" | "canceled";

export type TransferItem = {
    id: string;
    kind: TransferKind;
    itemKind?: "file" | "dir";
    name: string;
    loaded: number;
    total: number; // 0 = 未知
    state: TransferState;
    startedAt: number;
    updatedAt: number;
    speed: number; // bytes/sec
    eta?: number; // seconds (backend download)
    error?: string;
    destPath?: string;
    sourcePath?: string;
    filesDone?: number;
    filesTotal?: number;
    backend?: boolean;
};

const MaxFinished = 50;

export const transfersAtom = jotai.atom<TransferItem[]>([]);

// 速度采样（每条上传传输最近一次的数据点）
const speedSamples = new Map<string, { loaded: number; ts: number; speed: number }>();

// 取消回调（上传由前端循环检查；下载走后端 RPC）
const cancelHandlers = new Map<string, () => void>();

let backendInitialized = false;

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
            speed = prev.speed > 0 ? prev.speed * 0.65 + inst * 0.35 : inst;
        } else {
            speed = prev.speed;
        }
    }
    speedSamples.set(id, { loaded, ts: now, speed });
    return Math.round(speed);
}

function isActiveState(state: TransferState): boolean {
    return state === "waiting" || state === "running" || state === "paused";
}

export function upsertTransfer(patch: Partial<TransferItem> & { id: string }): void {
    const now = Date.now();
    globalStore.set(transfersAtom, (prev) => {
        const idx = prev.findIndex((item) => item.id === patch.id);
        if (idx < 0) {
            const state = (patch.state ?? "running") as TransferState;
            const item: TransferItem = {
                id: patch.id,
                kind: patch.kind ?? "download",
                itemKind: patch.itemKind,
                name: patch.name ?? "",
                loaded: patch.loaded ?? 0,
                total: patch.total ?? 0,
                state,
                startedAt: patch.startedAt ?? now,
                updatedAt: now,
                speed: patch.speed ?? 0,
                eta: patch.eta,
                error: patch.error,
                destPath: patch.destPath,
                sourcePath: patch.sourcePath,
                filesDone: patch.filesDone,
                filesTotal: patch.filesTotal,
                backend: patch.backend,
            };
            if (state === "running" && patch.speed === undefined) {
                item.speed = computeSpeed(item.id, item.loaded, now);
            }
            return [...prev, item].slice(-100);
        }
        const next = [...prev];
        const existing = next[idx];
        const item: TransferItem = { ...existing, ...patch, updatedAt: now };
        if (item.state === "running" && patch.speed === undefined) {
            item.speed = computeSpeed(item.id, item.loaded, now);
        } else if (patch.speed !== undefined) {
            item.speed = patch.speed;
        }
        if (item.state !== "failed" && patch.error === undefined) {
            item.error = undefined;
        }
        if (!isActiveState(item.state)) {
            item.speed = item.state === "done" ? 0 : item.speed;
            speedSamples.delete(item.id);
            cancelHandlers.delete(item.id);
        }
        next[idx] = item;
        // 已结束的只保留最近 MaxFinished 条
        const finished = next.filter((it) => !isActiveState(it.state));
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

export function removeTransfer(id: string): void {
    speedSamples.delete(id);
    cancelHandlers.delete(id);
    globalStore.set(transfersAtom, (prev) => prev.filter((item) => item.id !== id));
}

export function clearFinishedTransfers(): void {
    globalStore.set(transfersAtom, (prev) => prev.filter((item) => isActiveState(item.state)));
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

function normalizeBackendState(state?: string): TransferState {
    switch (state) {
        case "waiting":
        case "running":
        case "paused":
        case "done":
        case "failed":
        case "canceled":
            return state;
        default:
            return "running";
    }
}

export function applyBackendTask(task: TransferTaskStatus): void {
    if (task == null) {
        return;
    }
    upsertTransfer({
        id: task.id,
        kind: "download",
        itemKind: task.itemkind === "dir" ? "dir" : "file",
        name: task.name,
        loaded: task.loaded ?? 0,
        total: task.total ?? 0,
        state: normalizeBackendState(task.state),
        speed: task.speed ?? 0,
        eta: task.eta,
        error: task.error,
        destPath: task.destpath,
        sourcePath: task.sourcepath,
        filesDone: task.filesdone,
        filesTotal: task.filestotal,
        startedAt: task.startedat,
        backend: true,
    });
}

export function applyBackendEventData(data: TransferEventData): void {
    if (data == null) {
        return;
    }
    if (data.removedtaskid) {
        removeTransfer(data.removedtaskid);
        return;
    }
    if (data.task) {
        applyBackendTask(data.task);
    }
}

export function initBackendTransfers(client: WshClient): void {
    if (backendInitialized) {
        return;
    }
    backendInitialized = true;
    waveEventSubscribeSingle({
        eventType: "transfer",
        handler: (event) => {
            applyBackendEventData(event.data);
        },
    });
    RpcApi.TransferListCommand(client)
        .then((tasks) => {
            for (const task of tasks ?? []) {
                applyBackendTask(task);
            }
        })
        .catch((e) => {
            console.log("failed to load transfer list", e);
        });
}

// ---- backend transfer actions ----

export async function backendCancelTransfer(client: WshClient, id: string): Promise<void> {
    await RpcApi.TransferCancelCommand(client, id);
}

export async function backendPauseTransfer(client: WshClient, id: string): Promise<void> {
    await RpcApi.TransferPauseCommand(client, id);
}

export async function backendResumeTransfer(client: WshClient, id: string): Promise<void> {
    await RpcApi.TransferResumeCommand(client, id);
}

export async function backendRetryTransfer(client: WshClient, id: string): Promise<void> {
    await RpcApi.TransferRetryCommand(client, id);
}

export async function backendRemoveTransfer(client: WshClient, id: string): Promise<void> {
    await RpcApi.TransferRemoveCommand(client, id);
}

export async function backendClearTransfers(client: WshClient, all: boolean): Promise<void> {
    await RpcApi.TransferClearCommand(client, { all });
}
