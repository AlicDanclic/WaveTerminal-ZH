// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { collectDirPaths, uploadTreeToDir } from "./upload-util";

function makeFile(content: string, name: string): File {
    return new File([content], name, { type: "text/plain" });
}

describe("upload-util", () => {
    it("collectDirPaths 只收集需要创建的父目录，并按层级排序去重", () => {
        const items = [
            { file: makeFile("a", "a.txt"), relPath: "a.txt" },
            { file: makeFile("b", "b.txt"), relPath: "dir1/b.txt" },
            { file: makeFile("c", "c.txt"), relPath: "dir1/sub/c.txt" },
            { file: makeFile("d", "d.txt"), relPath: "dir2/d.txt" },
        ];
        expect(collectDirPaths(items)).toEqual(["dir1", "dir2", "dir1/sub"]);
    });

    it("uploadTreeToDir 先建目录、再按块写入（首块 truncate，其余 append）", async () => {
        const calls: { kind: string; path: string; opts?: any; dataLen?: number }[] = [];
        const rpc = {
            FileMkdirCommand: async (_c: any, data: FileData) => {
                calls.push({ kind: "mkdir", path: data.info.path });
            },
            FileWriteCommand: async (_c: any, data: FileData) => {
                calls.push({ kind: "write", path: data.info.path, opts: data.info.opts, dataLen: data.data64.length });
            },
            FileAppendCommand: async (_c: any, data: FileData) => {
                calls.push({ kind: "append", path: data.info.path, opts: data.info.opts, dataLen: data.data64.length });
            },
        };
        const items = [
            { file: makeFile("hello", "top.txt"), relPath: "top.txt" },
            { file: makeFile("nested", "n.txt"), relPath: "dir1/sub/n.txt" },
        ];
        const progress: string[] = [];
        const fakeEncode = async (blob: Blob) => "QUJD";
        await uploadTreeToDir(
            rpc as any,
            {} as any,
            "/target",
            "",
            items,
            (p) => progress.push(`${p.name}:${p.loaded}/${p.total}`),
            fakeEncode
        );

        const mkdirs = calls.filter((c) => c.kind === "mkdir").map((c) => c.path);
        expect(mkdirs).toEqual(["wsh://local//target/dir1", "wsh://local//target/dir1/sub"]);
        const writes = calls.filter((c) => c.kind === "write" || c.kind === "append");
        expect(writes.map((c) => c.path)).toEqual([
            "wsh://local//target/top.txt",
            "wsh://local//target/dir1/sub/n.txt",
        ]);
        expect(writes.every((c) => c.kind === "write")).toBe(true); // 内容都很小，只有首块
        expect(progress).toEqual(["top.txt:5/5", "dir1/sub/n.txt:6/6"]);
    });

    it("超过分块大小时后续块走 append", async () => {
        const calls: string[] = [];
        const rpc = {
            FileMkdirCommand: async () => {},
            FileWriteCommand: async (_c: any, data: FileData) => {
                calls.push("write:" + data.info.opts?.truncate);
            },
            FileAppendCommand: async () => {
                calls.push("append");
            },
        };
        // 用 Blob 模拟大文件：构造 7MB 的 File 需要真实内存，这里用 slice 覆盖不到，直接造一个 7MB 文本
        const big = new File([new Uint8Array(7 * 1024 * 1024)], "big.bin");
        await uploadTreeToDir(
            rpc as any,
            {} as any,
            "/target",
            "",
            [{ file: big, relPath: "big.bin" }],
            () => {},
            async () => "QUJD"
        );
        expect(calls[0]).toBe("write:true");
        expect(calls.slice(1)).toEqual(["append", "append"]);
    }, 30000);
});
