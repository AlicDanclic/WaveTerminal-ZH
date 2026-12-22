// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { compareFileInfoForSort } from "./preview-directory";

describe("preview 目录排序", () => {
    it("目录在前，文件在后，同组内按名称（自然排序）", () => {
        const entries = [
            { name: "b.txt", isdir: false },
            { name: "dir2", isdir: true },
            { name: "a.txt", isdir: false },
            { name: "dir10", isdir: true },
            { name: "dir1", isdir: true },
            { name: "file10.txt", isdir: false },
            { name: "file2.txt", isdir: false },
        ];
        const sorted = [...entries].sort(compareFileInfoForSort);
        expect(sorted.map((e) => e.name)).toEqual([
            "dir1",
            "dir2",
            "dir10",
            "a.txt",
            "b.txt",
            "file2.txt",
            "file10.txt",
        ]);
    });

    it("相同类型同一名称时返回 0（稳定排序）", () => {
        expect(compareFileInfoForSort({ name: "x", isdir: false }, { name: "x", isdir: false })).toBe(0);
        expect(compareFileInfoForSort({ name: "x", isdir: true }, { name: "x", isdir: true })).toBe(0);
    });
});
