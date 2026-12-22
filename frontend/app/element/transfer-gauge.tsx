// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import * as React from "react";

// 圆形表盘（进度环）：用于上传/下载进度显示
// - 有确定总量时显示百分比弧线 + 中心数字
// - 总量未知时显示旋转的虚线弧（不确定态）

export type TransferGaugeProps = {
    percent?: number | null; // null/undefined = 不确定态
    size?: number; // 直径 px，默认 48
    strokeWidth?: number; // 环宽 px，默认 5
    label?: string; // 环下方一行说明
    color?: string;
    failed?: boolean;
    done?: boolean;
};

const SpinKeyframes = `@keyframes wave-gauge-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`;
let keyframesInjected = false;

function ensureKeyframes(): void {
    if (keyframesInjected || typeof document === "undefined") {
        return;
    }
    keyframesInjected = true;
    const styleElem = document.createElement("style");
    styleElem.setAttribute("data-wave-gauge", "1");
    styleElem.textContent = SpinKeyframes;
    document.head.appendChild(styleElem);
}

export function TransferGauge({
    percent,
    size = 48,
    strokeWidth = 5,
    label,
    color = "var(--accent-color)",
    failed = false,
    done = false,
}: TransferGaugeProps): React.ReactElement {
    React.useEffect(() => ensureKeyframes(), []);

    const radius = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * radius;
    const indeterminate = percent == null;
    const pct = indeterminate ? 0 : Math.max(0, Math.min(100, percent));
    const dashOffset = circumference * (1 - pct / 100);
    const ringColor = failed ? "var(--error-color)" : done ? "var(--success-color, #58c142)" : color;

    const ringStyle: React.CSSProperties = indeterminate
        ? {
              strokeDasharray: `${circumference * 0.25} ${circumference * 0.75}`,
              transformOrigin: `${size / 2}px ${size / 2}px`,
              animation: "wave-gauge-spin 1.1s linear infinite",
          }
        : {
              strokeDasharray: `${circumference} ${circumference}`,
              strokeDashoffset: dashOffset,
              transition: "stroke-dashoffset 260ms ease-out",
          };

    return (
        <div className="flex flex-col items-center justify-center shrink-0" style={{ width: size }}>
            <div className="relative" style={{ width: size, height: size }}>
                <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ display: "block" }}>
                    <circle
                        cx={size / 2}
                        cy={size / 2}
                        r={radius}
                        fill="none"
                        stroke="var(--border-color)"
                        strokeWidth={strokeWidth}
                    />
                    <circle
                        cx={size / 2}
                        cy={size / 2}
                        r={radius}
                        fill="none"
                        stroke={ringColor}
                        strokeWidth={strokeWidth}
                        strokeLinecap="round"
                        transform={`rotate(-90 ${size / 2} ${size / 2})`}
                        style={ringStyle}
                    />
                </svg>
                {!indeterminate && (
                    <div
                        className="absolute inset-0 flex items-center justify-center tabular-nums"
                        style={{ fontSize: Math.max(10, Math.round(size / 3.6)), color: "var(--main-text-color)" }}
                    >
                        {Math.round(pct)}%
                    </div>
                )}
            </div>
            {label && (
                <div
                    className="mt-[2px] w-full truncate text-center text-[10px] leading-[12px]"
                    style={{ color: "var(--secondary-text-color)" }}
                    title={label}
                >
                    {label}
                </div>
            )}
        </div>
    );
}
