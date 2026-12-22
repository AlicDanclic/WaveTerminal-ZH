// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { t } from "@/i18n/i18n";

// sysinfo 横向条形图模式的纯函数（便于单测，不依赖 React / Plot）

/**
 * 把指标当前值换算成 0..1 的填充比例。异常/非有限值一律回 0，避免 NaN 让条形消失或撑爆。
 */
export function computeBarFraction(value: number, min: number, max: number): number {
    if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
        return 0;
    }
    const frac = (value - min) / (max - min);
    if (frac < 0) {
        return 0;
    }
    if (frac > 1) {
        return 1;
    }
    return frac;
}

/** cpu:3 -> "3 号核心"；其它指标返回 null */
export function formatCoreName(yval: string): string | null {
    const coreMatch = /^cpu:(\d+)$/.exec(yval);
    if (coreMatch == null) {
        return null;
    }
    return t("Core {n}", { n: coreMatch[1] });
}

/** 指标在条形图左侧显示的名字（走 i18n，词典缺失时回退英文原名） */
export function formatMetricName(yval: string, meta?: TimeSeriesMeta): string {
    const coreName = formatCoreName(yval);
    if (coreName != null) {
        return coreName;
    }
    return t(meta?.name ?? yval);
}

/** 指标当前值的展示文案，例如 "42%" / "3.2GB" */
export function formatMetricValue(value: number, meta?: TimeSeriesMeta): string {
    const decimals = meta?.decimalPlaces ?? 0;
    const unit = meta?.label ?? "";
    if (!Number.isFinite(value)) {
        return "--";
    }
    return `${value.toFixed(decimals)}${unit}`;
}
