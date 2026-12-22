// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { getLanguage, normalizeLanguage, setLanguage, t } from "./i18n";

describe("i18n", () => {
    it("把系统 locale 归一化为受支持语言", () => {
        expect(normalizeLanguage("zh-CN")).toBe("zh-CN");
        expect(normalizeLanguage("zh-Hans-CN")).toBe("zh-CN");
        expect(normalizeLanguage("zh_TW")).toBe("zh-CN");
        expect(normalizeLanguage("en-US")).toBe("en-US");
        expect(normalizeLanguage("fr-FR")).toBe("en-US");
        expect(normalizeLanguage(null)).toBe("en-US");
    });

    it("英文原文作为 key，可回退到英文", () => {
        setLanguage("en-US", false);
        expect(getLanguage()).toBe("en-US");
        expect(t("Close Block")).toBe("Close Block");
        expect(t("This key does not exist")).toBe("This key does not exist");
    });

    it("中文词典生效", () => {
        setLanguage("zh-CN", false);
        expect(getLanguage()).toBe("zh-CN");
        expect(t("Close Block")).toBe("关闭块");
        expect(t("Settings")).toBe("设置");
    });

    it("支持 {name} 插值", () => {
        setLanguage("zh-CN", false);
        expect(t("Hello {name}", { name: "Wave" })).toBe("Hello Wave");
        expect(t("Hello {name}", {})).toBe("Hello {name}");
    });
});
