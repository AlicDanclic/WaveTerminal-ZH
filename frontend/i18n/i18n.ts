// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { zhCN } from "./zh-cn";

// 汉化 i18n 核心（零依赖，可同时用于 renderer 与 emain 主进程）
// ---------------------------------------------------------------------------
// 设计要点：以「英文原文」作为 key，词典只负责 英文 -> 其他语言 的映射。
//   * 未翻译的条目自动回退为英文原文，界面永远不会出现空白或 [missing] 占位
//   * 调用处只需包裹一层 t("Close Block")，diff 极小、可读性高
//   * 词典缺失/拼写不一致时退化为英文，不影响功能
// 用法：
//   import { t } from "@/i18n/i18n";
//   t("Close Block")                        // 静态文案
//   t("Copied {count} files", { count: 3 }) // 带插值变量
//   import { useT } from "@/i18n/react";     // React 组件内（语言切换后自动重渲染）
//   const t = useT();
//   <button>{t("Settings")}</button>

export type WaveLanguage = "en-US" | "zh-CN";

export type TranslateVars = Record<string, string | number | null | undefined>;

const DICTIONARIES: Record<string, Record<string, string>> = {
    "zh-CN": zhCN,
};

const STORAGE_KEY = "wave:language";
const CHANGE_EVENT = "wave:languagechange";

const listeners = new Set<() => void>();

// 把任意 locale 归一化为受支持的语言；未支持的语言返回 en-US
export function normalizeLanguage(locale: string | null | undefined): WaveLanguage {
    if (!locale) return "en-US";
    const lang = locale.toLowerCase().replace("_", "-");
    if (lang.startsWith("zh")) {
        // 繁体（zh-TW / zh-HK / zh-Hant）暂时与简体共用一套译文
        return "zh-CN";
    }
    return "en-US";
}

// 是否在 Electron 主进程（无 navigator / localStorage）
function inRenderer(): boolean {
    return typeof window !== "undefined" && typeof document !== "undefined";
}

function readStoredLanguage(): WaveLanguage | null {
    if (!inRenderer()) return null;
    try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        if (!saved) return null;
        if (saved === "en-US" || saved === "zh-CN") return saved;
        return normalizeLanguage(saved);
    } catch {
        return null;
    }
}

function detectSystemLanguage(): WaveLanguage {
    if (inRenderer()) {
        const navLang = typeof navigator !== "undefined" ? navigator.language : null;
        return normalizeLanguage(navLang);
    }
    // 主进程侧：由 emain 启动时通过 setLanguage(app.getLocale()) 注入；默认英文
    return "en-US";
}

let currentLanguage: WaveLanguage = readStoredLanguage() ?? detectSystemLanguage();

export function getLanguage(): WaveLanguage {
    return currentLanguage;
}

// 切换界面语言，持久化到 localStorage 并通知订阅者（React 会自动重渲染）
export function setLanguage(locale: string | null | undefined, persist: boolean = true): void {
    const next = normalizeLanguage(locale);
    if (persist && inRenderer()) {
        try {
            window.localStorage.setItem(STORAGE_KEY, next);
        } catch {
            // ignore quota / privacy mode failures
        }
    }
    if (next === currentLanguage) return;
    currentLanguage = next;
    for (const listener of listeners) {
        try {
            listener();
        } catch {
            // 单个订阅者异常不影响其他订阅者
        }
    }
    if (inRenderer() && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        try {
            window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: next }));
        } catch {
            // ignore
        }
    }
}

export function isChinese(): boolean {
    return currentLanguage === "zh-CN";
}

// 订阅语言变化，返回取消订阅函数
export function onLanguageChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function interpolate(template: string, vars?: TranslateVars): string {
    if (!vars) return template;
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (whole, name: string) => {
        const value = vars[name];
        return value == null ? whole : String(value);
    });
}

// 核心翻译函数：英文原文 -> 当前语言；无译文时返回原文
export function t(message: string, vars?: TranslateVars): string {
    if (!message) return message;
    const dict = DICTIONARIES[currentLanguage];
    const translated = dict?.[message] ?? message;
    return interpolate(translated, vars);
}

// 与 t 等价，作为 formatMessage 语义的名字（emain 菜单等场景可读性更好）
export const formatMessage = t;

// 一次性导出全部译文，便于外部（如设置页预览/测试）读取
export function getDictionary(locale: string = currentLanguage): Record<string, string> {
    return DICTIONARIES[normalizeLanguage(locale)] ?? {};
}

// 已翻译条目数量（用于显示汉化覆盖率）
export function getTranslationCount(): number {
    return Object.keys(DICTIONARIES["zh-CN"] ?? {}).length;
}
