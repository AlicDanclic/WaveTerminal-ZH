// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package web

import (
	"testing"
)

func TestResolveStreamRange(t *testing.T) {
	tests := []struct {
		name        string
		size        int64
		header      string
		ok          bool
		wantPartial bool
		wantStart   int64
		wantEnd     int64
		wantLength  int64
	}{
		{"no range", 100, "", true, false, 0, 99, 100},
		{"empty file", 0, "", true, false, 0, -1, 0},
		{"open end", 100, "bytes=0-", true, true, 0, 99, 100},
		{"open end offset", 100, "bytes=50-", true, true, 50, 99, 50},
		{"closed range", 100, "bytes=10-20", true, true, 10, 20, 11},
		// 关键回归：请求结束位置超过文件大小，必须夹紧到文件末尾，
		// 否则 Content-Length 会大于实际能流出的字节，下载结果是残缺文件。
		{"clamped end", 100, "bytes=90-1000", true, true, 90, 99, 10},
		{"suffix range", 100, "bytes=-10", true, true, 90, 99, 10},
		{"suffix larger than file", 100, "bytes=-200", true, true, 0, 99, 100},
		{"start beyond eof", 100, "bytes=200-", false, false, 0, 0, 0},
		{"suffix on empty file", 0, "bytes=-10", false, false, 0, 0, 0},
		{"garbage", 100, "bytes=abc", false, false, 0, 0, 0},
		{"suffix without length", 100, "bytes=-", false, false, 0, 0, 0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := resolveStreamRange(tc.size, tc.header)
			if ok != tc.ok {
				t.Fatalf("ok = %v, want %v", ok, tc.ok)
			}
			if !ok {
				return
			}
			if got.Partial != tc.wantPartial || got.Start != tc.wantStart || got.End != tc.wantEnd || got.Length != tc.wantLength {
				t.Fatalf("range = %+v, want partial=%v start=%d end=%d length=%d",
					got, tc.wantPartial, tc.wantStart, tc.wantEnd, tc.wantLength)
			}
		})
	}
}
