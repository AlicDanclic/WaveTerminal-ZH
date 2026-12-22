// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package wshremote

import "testing"

func TestGetDiskDataMultipleMounts(t *testing.T) {
	values := map[string]float64{}
	labels := map[string]string{}
	getDiskData(values, labels)
	if _, ok := values["disk:total"]; !ok {
		t.Fatalf("aggregate disk:total missing (values=%v)", values)
	}
	count := 0
	for key := range values {
		if key == "disk:total" || key == "disk:used" || key == "disk:free" || key == "disk:percent" {
			continue
		}
		if key[len(key)-6:] == ":total" {
			count++
		}
	}
	if count == 0 {
		t.Fatalf("expected at least one per-mount disk entry, values=%v", values)
	}
	for i := 0; i < count; i++ {
		prefix := "disk:" + itoa(i)
		total, ok := values[prefix+":total"]
		if !ok || total <= 0 {
			t.Fatalf("mount %d total invalid: %v", i, total)
		}
		used := values[prefix+":used"]
		if used < 0 || used > total {
			t.Fatalf("mount %d used=%v total=%v invalid", i, used, total)
		}
		pct := values[prefix+":percent"]
		if pct < 0 || pct > 100 {
			t.Fatalf("mount %d percent=%v invalid", i, pct)
		}
		if labels[prefix] == "" {
			t.Fatalf("mount %d label missing", i)
		}
		t.Logf("mount %d: label=%q total=%.1fGB used=%.1fGB pct=%.1f%%", i, labels[prefix], total, used, pct)
	}
	t.Logf("aggregate: total=%.1fGB used=%.1fGB pct=%.1f%%", values["disk:total"], values["disk:used"], values["disk:percent"])
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	digits := ""
	for i > 0 {
		digits = string(rune('0'+i%10)) + digits
		i /= 10
	}
	return digits
}
