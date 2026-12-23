// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { SETTINGS_GROUPS, SETTINGS_META, SETTINGS_META_BY_KEY, inferSettingMeta } from "./settings-meta";
import settingsSchema from "../../../../schema/settings.json";

// schema 里每个具体设置项（排除 `app:*` 这类通配）都应有可视化元数据：
// 否则新增设置会悄悄落到「高级/其他」里，label 变成原始 key。
describe("settings visual metadata coverage", () => {
    const realKeys = Object.keys(settingsSchema.$defs.SettingsType.properties).filter((k) => !k.endsWith(":*"));

    it("covers every concrete schema setting", () => {
        const missing = realKeys.filter((k) => SETTINGS_META_BY_KEY[k] == null);
        expect(missing).toEqual([]);
    });

    it("has no duplicate or unknown keys", () => {
        const keys = SETTINGS_META.map((m) => m.key);
        expect(new Set(keys).size).toBe(keys.length);
        const extras = keys.filter((k) => !realKeys.includes(k));
        expect(extras).toEqual([]);
    });

    it("puts every entry in a declared group", () => {
        const groupIds = new Set(SETTINGS_GROUPS.map((g) => g.id));
        for (const m of SETTINGS_META) {
            expect(groupIds.has(m.group)).toBe(true);
        }
    });

    it("infers control type for unknown keys", () => {
        expect(inferSettingMeta("term:newbool", true).control).toBe("toggle");
        expect(inferSettingMeta("term:newnum", 3).control).toBe("number");
        expect(inferSettingMeta("app:newtext", "x").control).toBe("text");
        expect(inferSettingMeta("app:newobj", { a: 1 }).control).toBe("json");
        expect(inferSettingMeta("term:newbool", true).group).toBe("terminal");
    });
});
