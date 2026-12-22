// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { setLanguage } from "@/i18n/i18n";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { computeBarFraction, formatCoreName, formatMetricName, formatMetricValue } from "./sysinfo-bars";

describe("sysinfo bars helpers", () => {
    beforeEach(() => {
        setLanguage("zh-CN", false);
    });
    afterAll(() => {
        setLanguage("en-US", false);
    });

    it("clamps fractions to 0..1", () => {
        expect(computeBarFraction(50, 0, 100)).toBe(0.5);
        expect(computeBarFraction(-10, 0, 100)).toBe(0);
        expect(computeBarFraction(150, 0, 100)).toBe(1);
        expect(computeBarFraction(0, 0, 100)).toBe(0);
        expect(computeBarFraction(100, 0, 100)).toBe(1);
    });

    it("returns 0 for degenerate inputs", () => {
        expect(computeBarFraction(NaN, 0, 100)).toBe(0);
        expect(computeBarFraction(5, NaN, 100)).toBe(0);
        expect(computeBarFraction(5, 0, NaN)).toBe(0);
        expect(computeBarFraction(5, 10, 10)).toBe(0);
        expect(computeBarFraction(5, 10, 5)).toBe(0);
    });

    it("maps core metrics to friendly names", () => {
        expect(formatCoreName("cpu:3")).toBe("3 号核心");
        expect(formatCoreName("cpu")).toBeNull();
        expect(formatCoreName("mem:used")).toBeNull();
    });

    it("falls back to the english name when not translated", () => {
        expect(formatMetricName("cpu", { name: "Something Untranslated" } as TimeSeriesMeta)).toBe(
            "Something Untranslated"
        );
        expect(formatMetricName("mem:used", { name: "Memory Used" } as TimeSeriesMeta)).toBe("内存已用");
    });

    it("formats values with unit and precision", () => {
        expect(formatMetricValue(42.4, { label: "%", decimalPlaces: 0 } as TimeSeriesMeta)).toBe("42%");
        expect(formatMetricValue(3.25, { label: "GB", decimalPlaces: 1 } as TimeSeriesMeta)).toBe("3.3GB");
        expect(formatMetricValue(NaN, { label: "%" } as TimeSeriesMeta)).toBe("--");
    });

    it("switches language for metric names", () => {
        setLanguage("en-US", false);
        expect(formatMetricName("cpu", { name: "CPU %" } as TimeSeriesMeta)).toBe("CPU %");
        setLanguage("zh-CN", false);
        expect(formatMetricName("cpu", { name: "CPU %" } as TimeSeriesMeta)).toBe("CPU 占用");
    });
});
