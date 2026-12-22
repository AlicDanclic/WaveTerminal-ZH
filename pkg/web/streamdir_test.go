// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package web

import "testing"

func TestSanitizeArchiveName(t *testing.T) {
	tests := []struct {
		in   string
		fb   string
		want string
	}{
		{"", "mydir", "mydir.zip"},
		{"  ", "mydir", "mydir.zip"},
		{"photos", "mydir", "photos.zip"},
		{"photos.zip", "mydir", "photos.zip"},
		{"a/b\\c", "mydir", "a_b_c.zip"},
		{"中文目录", "mydir", "中文目录.zip"},
		{"..", "mydir", "mydir.zip"},
		{"x\x00y", "mydir", "xy.zip"},
	}
	for _, tc := range tests {
		got := sanitizeArchiveName(tc.in, tc.fb)
		if got != tc.want {
			t.Fatalf("sanitizeArchiveName(%q, %q) = %q, want %q", tc.in, tc.fb, got, tc.want)
		}
	}
}
