// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, beforeEach } from "vitest";
import {
    clearFinishedTransfers,
    formatTransferSpeed,
    transfersAtom,
    upsertTransfer,
    cancelTransfer,
    registerTransferCancelHandler,
    applyBackendTask,
    applyBackendEventData,
    removeTransfer,
} from "./transfers";
import { globalStore } from "./jotaiStore";

describe("transfers store", () => {
    beforeEach(() => {
        globalStore.set(transfersAtom, []);
    });

    it("新增/更新传输记录", () => {
        upsertTransfer({ id: "a", kind: "upload", name: "f.bin", loaded: 1, total: 10 });
        let items = globalStore.get(transfersAtom);
        expect(items).toHaveLength(1);
        expect(items[0].state).toBe("running");
        upsertTransfer({ id: "a", loaded: 9 });
        items = globalStore.get(transfersAtom);
        expect(items[0].loaded).toBe(9);
        upsertTransfer({ id: "a", state: "done" });
        expect(globalStore.get(transfersAtom)[0].state).toBe("done");
    });

    it("清除已完成，保留进行中", () => {
        upsertTransfer({ id: "a", state: "done", name: "a" });
        upsertTransfer({ id: "b", state: "failed", name: "b" });
        upsertTransfer({ id: "c", state: "running", name: "c" });
        clearFinishedTransfers();
        const items = globalStore.get(transfersAtom);
        expect(items.map((i) => i.id)).toEqual(["c"]);
    });

    it("取消会调用注册的回调并标记 canceled", () => {
        let called = false;
        registerTransferCancelHandler("x", () => {
            called = true;
        });
        upsertTransfer({ id: "x", state: "running", name: "x" });
        cancelTransfer("x");
        expect(called).toBe(true);
        expect(globalStore.get(transfersAtom)[0].state).toBe("canceled");
    });

    it("速度格式化", () => {
        expect(formatTransferSpeed(0)).toBe("");
        expect(formatTransferSpeed(1024)).toBe("1.0KB/s");
        expect(formatTransferSpeed(5 * 1024 * 1024)).toBe("5.0MB/s");
    });

    it("后端任务状态映射到传输中心", () => {
        applyBackendTask({
            id: "tx-1",
            kind: "download",
            itemkind: "file",
            state: "paused",
            name: "big.bin",
            destpath: "/tmp/big.bin",
            total: 1000,
            loaded: 400,
            speed: 0,
            startedat: 10,
            updatedat: 20,
        });
        let items = globalStore.get(transfersAtom);
        expect(items).toHaveLength(1);
        expect(items[0].backend).toBe(true);
        expect(items[0].state).toBe("paused");
        expect(items[0].destPath).toBe("/tmp/big.bin");
        expect(items[0].loaded).toBe(400);
        // waiting/paused are active and must survive clearFinishedTransfers
        applyBackendTask({
            id: "tx-2",
            kind: "download",
            state: "waiting",
            name: "wait.bin",
            startedat: 11,
            updatedat: 21,
        });
        clearFinishedTransfers();
        items = globalStore.get(transfersAtom);
        expect(items.map((i) => i.id)).toEqual(["tx-1", "tx-2"]);
        applyBackendEventData({ removedtaskid: "tx-1" });
        items = globalStore.get(transfersAtom);
        expect(items.map((i) => i.id)).toEqual(["tx-2"]);
        removeTransfer("tx-2");
        expect(globalStore.get(transfersAtom)).toHaveLength(0);
    });
});
