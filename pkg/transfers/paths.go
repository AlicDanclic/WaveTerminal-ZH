// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

package transfers

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
	"unicode"
)

var (
	windowsReservedNames = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$`)
	illegalPathChars     = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1f]`)
)

// ExpandUserPath expands a leading "~" and makes the path absolute when possible.
func ExpandUserPath(p string) string {
	if p == "" {
		return ""
	}
	home, err := os.UserHomeDir()
	if err == nil {
		if p == "~" {
			p = home
		} else if strings.HasPrefix(p, "~/") || strings.HasPrefix(p, "~\\") {
			p = filepath.Join(home, p[2:])
		}
	}
	if abs, err := filepath.Abs(p); err == nil {
		return abs
	}
	return filepath.Clean(p)
}

// DefaultDownloadsDir returns the platform's default user downloads directory.
func DefaultDownloadsDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "."
	}
	if runtime.GOOS == "linux" {
		configDir := os.Getenv("XDG_CONFIG_HOME")
		if configDir == "" {
			configDir = filepath.Join(home, ".config")
		}
		if data, err := os.ReadFile(filepath.Join(configDir, "user-dirs.dirs")); err == nil {
			for _, line := range strings.Split(string(data), "\n") {
				line = strings.TrimSpace(line)
				if !strings.HasPrefix(line, "XDG_DOWNLOAD_DIR=") {
					continue
				}
				val := strings.TrimPrefix(line, "XDG_DOWNLOAD_DIR=")
				val = strings.Trim(val, `"`)
				val = strings.ReplaceAll(val, "$HOME", home)
				if val != "" {
					return filepath.Clean(val)
				}
			}
		}
	}
	return filepath.Join(home, "Downloads")
}

// SanitizePathSegment cleans a filename or connection name for use as a single path segment.
func SanitizePathSegment(name string) string {
	name = strings.TrimSpace(name)
	name = illegalPathChars.ReplaceAllString(name, "_")
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, name)
	name = strings.TrimRight(name, ". ")
	if name == "" || name == "." || name == ".." {
		name = "download"
	}
	if windowsReservedNames.MatchString(name) {
		name = "_" + name
	}
	if len([]rune(name)) > 200 {
		r := []rune(name)
		name = string(r[:200])
	}
	return name
}

// ComputeDownloadDir builds the base download directory for a connection.
func ComputeDownloadDir(savePath string, groupByServer bool, addTimestamp bool, conn string, now time.Time) string {
	base := strings.TrimSpace(savePath)
	if base == "" {
		base = DefaultDownloadsDir()
	}
	base = ExpandUserPath(base)
	if groupByServer && conn != "" && conn != "local" {
		base = filepath.Join(base, SanitizePathSegment(conn))
	}
	if addTimestamp {
		base = filepath.Join(base, now.Format("20060102-150405"))
	}
	return base
}

// UniquePath returns a non-existing path by appending (1), (2), ... before the extension.
func UniquePath(dest string, isDir bool) string {
	if !PathExists(dest) {
		return dest
	}
	dir := filepath.Dir(dest)
	base := filepath.Base(dest)
	ext := ""
	if !isDir {
		ext = filepath.Ext(base)
		base = strings.TrimSuffix(base, ext)
	}
	for i := 1; i < 1000; i++ {
		candidate := filepath.Join(dir, base+" ("+itoa(i)+")"+ext)
		if !PathExists(candidate) {
			return candidate
		}
	}
	return filepath.Join(dir, base+" ("+itoa(1000)+")"+ext)
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	var buf [20]byte
	pos := len(buf)
	for i > 0 {
		pos--
		buf[pos] = byte('0' + i%10)
		i /= 10
	}
	return string(buf[pos:])
}

// PathExists reports whether path exists (following symlinks).
func PathExists(p string) bool {
	if p == "" {
		return false
	}
	_, err := os.Stat(p)
	return err == nil
}
