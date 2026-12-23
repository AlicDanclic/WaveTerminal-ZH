// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";

import { termCacheFileNameForSession, termFileNameForSession } from "./termwrap";

// 附加会话必须有独立的序列化快照文件：
// 只有原始 term:<sid> 时，2MB 环形缓冲一绕满就只能从半截 ANSI 流回放，
// 全屏 TUI（alt-screen）无法重建（表现为切回后内容残缺、只有 resize 才恢复）。
describe("per-session terminal file names", () => {
    it("keeps the legacy main-session file names", () => {
        expect(termFileNameForSession("")).toBe("term");
        expect(termFileNameForSession("main")).toBe("term");
        expect(termCacheFileNameForSession("")).toBe("cache:term:full");
        expect(termCacheFileNameForSession("main")).toBe("cache:term:full");
    });

    it("gives additional sessions their own raw and cache files", () => {
        expect(termFileNameForSession("s1")).toBe("term:s1");
        expect(termCacheFileNameForSession("s1")).toBe("cache:term:full:s1");
    });
});
