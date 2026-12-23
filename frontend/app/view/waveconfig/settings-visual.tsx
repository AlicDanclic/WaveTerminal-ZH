// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { globalStore } from "@/app/store/jotaiStore";
import type { WaveConfigViewModel } from "@/app/view/waveconfig/waveconfig-model";
import type { WaveConfigEnv } from "@/app/view/waveconfig/waveconfigenv";
import { useWaveEnv } from "@/app/waveenv/waveenv";
import { useT } from "@/i18n/react";
import { cn } from "@/util/util";
import { useAtomValue, useSetAtom } from "jotai";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    SETTINGS_GROUPS,
    SETTINGS_META,
    type SettingMeta,
    type SettingsGroupId,
    inferSettingMeta,
} from "./settings-meta";

const SaveDebounceMs = 450;

const MetaOrder: Record<string, number> = Object.fromEntries(SETTINGS_META.map((m, i) => [m.key, i]));

type JsonParseResult = { obj: Record<string, any>; error?: undefined } | { obj?: undefined; error: string };

function parseSettingsJson(text: string): JsonParseResult {
    if (text == null || text.trim() === "") {
        return { obj: {} };
    }
    try {
        const parsed = JSON.parse(text);
        if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
            return { error: "settings.json must be a JSON object" };
        }
        return { obj: parsed as Record<string, any> };
    } catch (e: any) {
        return { error: e?.message ? String(e.message) : String(e) };
    }
}

// ────────────────────────────────────────────── 控件

type ControlProps = {
    meta: SettingMeta;
    value: any;
    onChange: (value: any) => void;
};

function ToggleControl({ value, onChange }: ControlProps) {
    const tr = useT();
    const on = Boolean(value);
    return (
        <button
            type="button"
            role="switch"
            aria-checked={on}
            onClick={() => onChange(!on)}
            className={cn(
                "relative h-7 w-[64px] border-2 cursor-pointer transition-colors select-none",
                on ? "bg-accent/85 border-accent" : "bg-secondary/30 border-border hover:bg-secondary/50"
            )}
        >
            <span
                className={cn(
                    "absolute top-[3px] h-[22px] w-[22px] bg-white shadow-sm transition-all",
                    on ? "left-[36px]" : "left-[3px]"
                )}
            />
            <span
                className={cn(
                    "absolute top-1/2 -translate-y-1/2 text-[10px] font-semibold tracking-wide",
                    on ? "left-2 text-primary" : "right-2 text-muted-foreground"
                )}
            >
                {tr(on ? "On" : "Off")}
            </span>
        </button>
    );
}
ToggleControl.displayName = "ToggleControl";

function SelectControl({ meta, value, onChange }: ControlProps) {
    const tr = useT();
    const options = meta.options ?? [];
    const strVal = value == null ? "" : String(value);
    const known = options.some((o) => o.value === strVal);
    return (
        <div className="flex flex-wrap gap-1 justify-end">
            {options.map((opt) => {
                const active = opt.value === strVal;
                return (
                    <button
                        key={opt.value}
                        type="button"
                        onClick={() => onChange(opt.value)}
                        className={cn(
                            "px-3 py-1 text-sm border-2 cursor-pointer transition-colors",
                            active
                                ? "bg-accent/85 border-accent text-primary"
                                : "border-border text-secondary hover:bg-secondary/40"
                        )}
                    >
                        {tr(opt.label)}
                    </button>
                );
            })}
            {!known && strVal !== "" && (
                <span className="px-2 py-1 text-xs text-warning border-2 border-warning/40">
                    {tr("Unknown")}: {strVal}
                </span>
            )}
        </div>
    );
}
SelectControl.displayName = "SelectControl";

function formatNumber(value: number, step?: number): string {
    if (!Number.isFinite(value)) {
        return "";
    }
    if (step != null && step < 1) {
        const decimals = Math.max(0, Math.min(4, -Math.floor(Math.log10(step))));
        return value.toFixed(decimals).replace(/\.?0+$/, "");
    }
    return String(value);
}

// 带本地草稿的数字输入：允许中间状态（如 "-"、"1."），合法时立刻提交
function NumberField({
    value,
    min,
    max,
    step,
    unit,
    onChange,
}: {
    value: number;
    min?: number;
    max?: number;
    step?: number;
    unit?: string;
    onChange: (n: number) => void;
}) {
    const [draft, setDraft] = useState<string>(formatNumber(value, step));
    const focusedRef = useRef(false);

    useEffect(() => {
        if (!focusedRef.current) {
            setDraft(formatNumber(value, step));
        }
    }, [value, step]);

    const handleChange = (text: string) => {
        setDraft(text);
        if (text.trim() === "" || text === "-") {
            return;
        }
        const n = Number(text);
        if (!Number.isFinite(n)) {
            return;
        }
        onChange(n);
    };

    const handleBlur = () => {
        focusedRef.current = false;
        let n = Number(draft);
        if (!Number.isFinite(n)) {
            setDraft(formatNumber(value, step));
            return;
        }
        if (min != null && n < min) n = min;
        if (max != null && n > max) n = max;
        if (step != null && step > 0) {
            n = Math.round(n / step) * step;
            n = Number(formatNumber(n, step));
        }
        setDraft(formatNumber(n, step));
        if (n !== value) {
            onChange(n);
        }
    };

    return (
        <div className="flex items-center gap-1">
            <input
                type="text"
                inputMode="decimal"
                value={draft}
                onFocus={() => {
                    focusedRef.current = true;
                }}
                onChange={(e) => handleChange(e.target.value)}
                onBlur={handleBlur}
                onKeyDown={(e) => {
                    if (e.key === "Enter") {
                        (e.target as HTMLInputElement).blur();
                    }
                }}
                className="w-24 bg-secondary/20 border-2 border-border px-2 py-1 text-sm text-right font-mono outline-none focus:border-accent"
            />
            {unit && <span className="text-xs text-muted-foreground w-6">{unit}</span>}
        </div>
    );
}
NumberField.displayName = "NumberField";

function NumberControl({ meta, value, onChange }: ControlProps) {
    const num = typeof value === "number" && Number.isFinite(value) ? value : Number(value);
    return (
        <NumberField
            value={Number.isFinite(num) ? num : 0}
            min={meta.min}
            max={meta.max}
            step={meta.step ?? 1}
            unit={meta.unit}
            onChange={onChange}
        />
    );
}
NumberControl.displayName = "NumberControl";

function SliderControl({ meta, value, onChange }: ControlProps) {
    const num = typeof value === "number" && Number.isFinite(value) ? value : Number(value ?? 0);
    const min = meta.min ?? 0;
    const max = meta.max ?? 1;
    const step = meta.step ?? 0.05;
    const clamped = Math.min(max, Math.max(min, Number.isFinite(num) ? num : min));
    return (
        <div className="flex items-center gap-2">
            <input
                type="range"
                min={min}
                max={max}
                step={step}
                value={clamped}
                onChange={(e) => onChange(Number(e.target.value))}
                className="w-40 accent-[var(--accent-color)] cursor-pointer"
            />
            <span className="w-12 text-right text-xs font-mono tabular-nums text-secondary">
                {formatNumber(clamped, step)}
                {meta.unit ?? ""}
            </span>
        </div>
    );
}
SliderControl.displayName = "SliderControl";

function TextField({
    value,
    placeholder,
    password,
    onChange,
}: {
    value: string;
    placeholder?: string;
    password?: boolean;
    onChange: (s: string) => void;
}) {
    return (
        <input
            type={password ? "password" : "text"}
            value={value}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
            className="w-56 bg-secondary/20 border-2 border-border px-2 py-1 text-sm font-mono outline-none focus:border-accent"
        />
    );
}
TextField.displayName = "TextField";

function TextControl({ meta, value, onChange }: ControlProps) {
    return (
        <TextField
            value={value == null ? "" : String(value)}
            placeholder={meta.placeholder}
            password={meta.control === "password"}
            onChange={onChange}
        />
    );
}
TextControl.displayName = "TextControl";

// JSON 值（数组/对象，如 term:localshellopts）：本地草稿，合法 JSON 才提交
function JsonControl({ meta, value, onChange }: ControlProps) {
    const tr = useT();
    const external = useMemo(() => JSON.stringify(value ?? null, null, 2), [value]);
    const [draft, setDraft] = useState(external);
    const [err, setErr] = useState<string | null>(null);
    const focusedRef = useRef(false);

    useEffect(() => {
        if (!focusedRef.current) {
            setDraft(external);
        }
    }, [external]);

    const handleChange = (text: string) => {
        setDraft(text);
        try {
            const parsed = JSON.parse(text);
            setErr(null);
            onChange(parsed);
        } catch (e: any) {
            setErr(e?.message ? String(e.message) : String(e));
        }
    };

    return (
        <div className="flex flex-col items-end gap-1">
            <textarea
                value={draft}
                rows={2}
                placeholder={meta.placeholder}
                spellCheck={false}
                onFocus={() => {
                    focusedRef.current = true;
                }}
                onBlur={() => {
                    focusedRef.current = false;
                }}
                onChange={(e) => handleChange(e.target.value)}
                className="w-64 bg-secondary/20 border-2 border-border px-2 py-1 text-xs font-mono outline-none focus:border-accent resize-y"
            />
            {err && (
                <span className="text-[11px] text-error">
                    {tr("Invalid JSON")}: {err}
                </span>
            )}
        </div>
    );
}
JsonControl.displayName = "JsonControl";

function SettingControl({ meta, value, onChange }: ControlProps) {
    switch (meta.control) {
        case "toggle":
            return <ToggleControl meta={meta} value={value} onChange={onChange} />;
        case "select":
            return <SelectControl meta={meta} value={value} onChange={onChange} />;
        case "slider":
            return <SliderControl meta={meta} value={value} onChange={onChange} />;
        case "number":
            return <NumberControl meta={meta} value={value} onChange={onChange} />;
        case "password":
            return <TextControl meta={meta} value={value} onChange={onChange} />;
        case "json":
            return <JsonControl meta={meta} value={value} onChange={onChange} />;
        default:
            return <TextControl meta={meta} value={value} onChange={onChange} />;
    }
}
SettingControl.displayName = "SettingControl";

// ────────────────────────────────────────────── 主体

interface SettingsVisualContentProps {
    model: WaveConfigViewModel;
}

type Row = {
    meta: SettingMeta;
    key: string;
    overridden: boolean;
};

export const SettingsVisualContent = memo(({ model }: SettingsVisualContentProps) => {
    const tr = useT();
    const env = useWaveEnv<WaveConfigEnv>();
    const fileContent = useAtomValue(model.fileContentAtom);
    const isSaving = useAtomValue(model.isSavingAtom);
    const hasChanges = useAtomValue(model.hasEditedAtom);
    const errorMessage = useAtomValue(model.errorMessageAtom);
    const fullConfig = useAtomValue(env.atoms.fullConfigAtom);
    const setActiveTab = useSetAtom(model.activeTabAtom);

    const [selectedGroup, setSelectedGroup] = useState<SettingsGroupId>("terminal");
    const [search, setSearch] = useState("");

    const parsed = useMemo(() => parseSettingsJson(fileContent), [fileContent]);
    const settingsObj = parsed.obj ?? {};
    const fullSettings: Record<string, any> = (fullConfig as any)?.settings ?? {};

    const modelRef = useRef(model);
    modelRef.current = model;

    const scheduleSave = useCallback(() => {
        modelRef.current.scheduleSaveFile(SaveDebounceMs);
    }, []);

    // 离开可视化页（切到 Raw JSON / 关面板）：把没落盘的改动立刻保存
    useEffect(() => {
        return () => {
            void modelRef.current.flushScheduledSave();
        };
    }, []);

    const commit = useCallback(
        (mutate: (draft: Record<string, any>) => void) => {
            const cur = parseSettingsJson(globalStore.get(modelRef.current.fileContentAtom));
            if (cur.error != null) {
                return;
            }
            const next = { ...(cur.obj ?? {}) };
            mutate(next);
            const text = JSON.stringify(next, null, 2);
            globalStore.set(modelRef.current.fileContentAtom, text);
            modelRef.current.markAsEdited();
            scheduleSave();
        },
        [scheduleSave]
    );

    const setValue = useCallback(
        (key: string, value: any) => {
            commit((draft) => {
                draft[key] = value;
            });
        },
        [commit]
    );

    const resetValue = useCallback(
        (key: string) => {
            commit((draft) => {
                delete draft[key];
            });
        },
        [commit]
    );

    const rowsByGroup = useMemo(() => {
        const map = new Map<SettingsGroupId, Row[]>();
        for (const g of SETTINGS_GROUPS) {
            map.set(g.id, []);
        }
        const keys = new Set<string>(SETTINGS_META.map((m) => m.key));
        for (const key of Object.keys(settingsObj)) {
            keys.add(key);
        }
        for (const key of keys) {
            const overridden = Object.prototype.hasOwnProperty.call(settingsObj, key);
            const effValue = overridden ? settingsObj[key] : fullSettings[key];
            const meta = inferSettingMeta(key, overridden ? settingsObj[key] : effValue);
            const groupRows = map.get(meta.group) ?? map.get("advanced");
            groupRows.push({ meta, key, overridden });
        }
        for (const rows of map.values()) {
            rows.sort((a, b) => {
                const oa = MetaOrder[a.key] ?? Number.MAX_SAFE_INTEGER;
                const ob = MetaOrder[b.key] ?? Number.MAX_SAFE_INTEGER;
                if (oa !== ob) return oa - ob;
                return a.key.localeCompare(b.key);
            });
        }
        return map;
    }, [settingsObj, fullSettings]);

    const needle = search.trim().toLowerCase();
    const matches = useCallback(
        (row: Row) => {
            if (needle === "") return true;
            const label = tr(row.meta.label).toLowerCase();
            const desc = row.meta.desc ? tr(row.meta.desc).toLowerCase() : "";
            return (
                label.includes(needle) ||
                desc.includes(needle) ||
                row.key.toLowerCase().includes(needle)
            );
        },
        [needle, tr]
    );

    const renderRow = (row: Row) => {
        const { meta, key, overridden } = row;
        const effective = overridden ? settingsObj[key] : fullSettings[key];
        return (
            <div
                key={key}
                className="flex items-start justify-between gap-4 px-4 py-2.5 border-b border-border/40 hover:bg-hover"
            >
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm text-primary">
                        <span>{tr(meta.label)}</span>
                        {overridden && (
                            <span className="text-[10px] px-1 leading-4 border border-accent/50 text-accent">
                                {tr("Custom")}
                            </span>
                        )}
                    </div>
                    {meta.desc && <div className="text-xs text-muted-foreground mt-0.5">{tr(meta.desc)}</div>}
                    <div className="text-[10px] font-mono text-muted-foreground/60 mt-0.5">{key}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0 pt-0.5">
                    <SettingControl meta={meta} value={effective} onChange={(v) => setValue(key, v)} />
                    {overridden && (
                        <button
                            type="button"
                            title={tr("Reset to default")}
                            onClick={() => resetValue(key)}
                            className="w-7 h-7 flex items-center justify-center border-2 border-border text-muted-foreground hover:text-primary hover:border-accent cursor-pointer transition-colors"
                        >
                            <i className="fa fa-solid fa-rotate-left text-xs" />
                        </button>
                    )}
                </div>
            </div>
        );
    };

    // JSON 解析失败：表单不可用，只能去 Raw JSON 修
    if (parsed.error != null) {
        return (
            <div className="flex flex-col items-center justify-center gap-3 h-full p-8 text-center">
                <i className="fa fa-solid fa-triangle-exclamation text-error text-2xl" />
                <div className="text-primary font-medium">{tr("settings.json is not valid JSON")}</div>
                <div className="text-xs text-muted-foreground font-mono max-w-[520px] break-all">
                    {parsed.error}
                </div>
                <button
                    type="button"
                    onClick={() => setActiveTab("json")}
                    className="px-4 py-1.5 border-2 border-accent bg-accent/80 text-primary text-sm cursor-pointer hover:bg-accent transition-colors"
                >
                    {tr("Edit Raw JSON")}
                </button>
                <div className="text-xs text-muted-foreground">
                    {tr("Fix the JSON first, then come back to the visual settings.")}
                </div>
            </div>
        );
    }

    const totalCounts = rowsByGroup.get(selectedGroup)?.length ?? 0;

    return (
        <div className="@container flex flex-row w-full h-full min-h-0">
            {/* 左侧分类（Minecraft 设置页的 tab 列） */}
            <div className="flex flex-col w-52 shrink-0 border-r border-border bg-secondary/10">
                <div className="px-3 py-2 border-b border-border">
                    <input
                        type="text"
                        value={search}
                        placeholder={tr("Search settings...")}
                        onChange={(e) => setSearch(e.target.value)}
                        className="w-full bg-secondary/20 border-2 border-border px-2 py-1 text-sm outline-none focus:border-accent"
                    />
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto">
                    {needle !== ""
                        ? (() => {
                              const all = [...rowsByGroup.values()].flat();
                              const hit = all.filter(matches);
                              return (
                                  <div className="px-3 py-2 text-xs text-muted-foreground">
                                      {tr("Search results")}: {hit.length} / {all.length}
                                  </div>
                              );
                          })()
                        : null}
                    {SETTINGS_GROUPS.map((g) => {
                        const rows = rowsByGroup.get(g.id) ?? [];
                        const active = needle === "" && selectedGroup === g.id;
                        return (
                            <button
                                key={g.id}
                                type="button"
                                onClick={() => {
                                    setSearch("");
                                    setSelectedGroup(g.id);
                                }}
                                className={cn(
                                    "w-full flex items-center gap-2 px-3 py-2 text-left text-sm border-b border-border/40 cursor-pointer transition-colors",
                                    active
                                        ? "bg-accent/85 text-primary"
                                        : "text-secondary hover:bg-secondary/40"
                                )}
                            >
                                <i className={`fa fa-solid ${g.icon} w-4 text-center`} />
                                <span className="flex-1 truncate">{tr(g.label)}</span>
                                <span className="text-[10px] opacity-70 tabular-nums">{rows.length}</span>
                            </button>
                        );
                    })}
                </div>
                <div className="px-3 py-2 border-t border-border text-[11px] text-muted-foreground flex items-center gap-1.5">
                    <i className="fa fa-solid fa-cloud-arrow-up text-[11px]" />
                    <span>
                        {isSaving
                            ? tr("Saving...")
                            : hasChanges
                              ? tr("Pending...")
                              : tr("Saved")}
                    </span>
                </div>
            </div>

            {/* 右侧设置列表 */}
            <div className="flex flex-col flex-1 min-w-0 min-h-0">
                {errorMessage && (
                    <div className="bg-error text-primary px-4 py-2 border-b border-error text-sm">
                        {errorMessage}
                    </div>
                )}
                <div className="flex-1 min-h-0 overflow-y-auto">
                    {needle !== "" ? (
                        (() => {
                            const all = [...rowsByGroup.values()].flat();
                            const hits = all.filter(matches);
                            if (hits.length === 0) {
                                return (
                                    <div className="p-6 text-sm text-muted-foreground text-center">
                                        {tr("No settings match")}
                                    </div>
                                );
                            }
                            return (
                                <div>
                                    <div className="px-4 py-2 text-xs text-muted-foreground border-b border-border bg-secondary/10">
                                        {tr("Search results")}: {hits.length} / {all.length}
                                    </div>
                                    {hits.map(renderRow)}
                                </div>
                            );
                        })()
                    ) : (
                        (() => {
                            const grp = SETTINGS_GROUPS.find((g) => g.id === selectedGroup);
                            const rows = rowsByGroup.get(selectedGroup) ?? [];
                            return (
                                <div>
                                    <div className="px-4 py-2 border-b border-border bg-secondary/10 flex items-center gap-2 text-sm text-secondary">
                                        <i className={`fa fa-solid ${grp?.icon} text-xs`} />
                                        <span className="font-medium text-primary">{tr(grp?.label ?? "")}</span>
                                        <span className="text-xs text-muted-foreground ml-auto tabular-nums">
                                            {rows.length}
                                        </span>
                                    </div>
                                    {rows.length === 0 ? (
                                        <div className="p-6 text-sm text-muted-foreground text-center">
                                            {tr("No settings in this group")}
                                        </div>
                                    ) : (
                                        rows.map(renderRow)
                                    )}
                                </div>
                            );
                        })()
                    )}
                </div>
                <div className="px-4 py-1.5 border-t border-border text-[11px] text-muted-foreground">
                    {tr("Changes are saved to settings.json automatically. Use Raw JSON for full control.")}
                </div>
            </div>
        </div>
    );
});
SettingsVisualContent.displayName = "SettingsVisualContent";
