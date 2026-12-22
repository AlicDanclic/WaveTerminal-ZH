// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package conncontroller

import (
	"context"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/wavebase"
)

func TestIsWshVersionUpToDate(t *testing.T) {
	wavebase.WaveVersion = "0.14.6-beta.5"
	defer func() { wavebase.WaveVersion = "" }()

	cases := []struct {
		line     string
		wantUpTo bool
		desc     string
	}{
		{"wsh v0.14.6-beta.5+b202612191234", true, "同版本 + 带构建戳 -> 最新"},
		{"wsh v0.14.6-beta.5", false, "同版本但旧 wsh 无构建戳 -> 需重装"},
		{"wsh v0.14.5", false, "更低版本 -> 需重装"},
		{"wsh v0.15.0", true, "更高版本 -> 最新"},
		{"not-installed", false, "未安装 -> 需安装"},
	}
	for _, tc := range cases {
		upToDate, clientVersion, _, err := IsWshVersionUpToDate(context.Background(), tc.line)
		if err != nil {
			t.Fatalf("%s: unexpected error: %v", tc.desc, err)
		}
		if upToDate != tc.wantUpTo {
			t.Fatalf("%s: upToDate=%v want %v (clientVersion=%q)", tc.desc, upToDate, tc.wantUpTo, clientVersion)
		}
		t.Logf("%-40s -> upToDate=%v (%s)", tc.line, upToDate, tc.desc)
	}
}
