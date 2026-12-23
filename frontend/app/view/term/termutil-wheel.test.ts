// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { computeTuiWheelSteps } from "./termutil";

describe("computeTuiWheelSteps", () => {
    it("turns one 100px wheel notch into about three lines over two notches", () => {
        // cell height 18px → 100/18*0.5 ≈ 2.78 行/格
        const a = computeTuiWheelSteps(100, 0, 24, 18, 0);
        expect(a.steps).toBe(2);
        const b = computeTuiWheelSteps(100, 0, 24, 18, a.accum);
        expect(b.steps).toBe(3);
    });

    it("accumulates small trackpad deltas instead of dropping them", () => {
        let acc = 0;
        let total = 0;
        for (let i = 0; i < 10; i++) {
            const r = computeTuiWheelSteps(8, 0, 24, 18, acc);
            total += r.steps;
            acc = r.accum;
        }
        expect(total).toBeGreaterThan(0);
    });

    it("keeps sign for scroll up/down and handles line/page modes", () => {
        expect(computeTuiWheelSteps(-100, 0, 24, 18, 0).steps).toBeLessThan(0);
        expect(computeTuiWheelSteps(3, 1, 24, 18, 0)).toEqual({ steps: 3, accum: 0 });
        expect(computeTuiWheelSteps(-1, 2, 24, 18, 0).steps).toBe(-24);
    });

    it("clamps absurd deltas", () => {
        expect(computeTuiWheelSteps(999999, 0, 24, 18, 0).steps).toBe(60);
    });
});
