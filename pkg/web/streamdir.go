// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package web

import (
	"archive/zip"
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/remote/fileshare/wshfs"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

// 文件夹打包下载（zip）
// ---------------------------------------------------------------------------
// 边遍历边写 zip，直接流到 HTTP 响应，不落任何临时文件：
//   1) 先 stat 根目录，确认存在且是目录（404/400 在开流之前返回，避免把错误文本存成 zip）
//   2) 显式栈 DFS 遍历子目录（一次 list 一层，兼容本地与远程连接）
//   3) 每个文件用 openFileStream 流式读取，写进对应的 zip entry（deflate）
//   4) 结束后写 zip 中央目录（必须，否则归档不可用）
// 约束：跳过符号链接（避免环）、跳过无权限/读失败文件（记录日志继续）；条目数/总字节有上限保护。

const (
	maxZipFileCount  = 100000         // 最多打包文件数
	maxZipTotalBytes = int64(8) << 30 // 最多打包 8 GiB
	maxZipDepth      = 64             // 最大目录深度
)

type zipDirItem struct {
	uri   string // 带连接前缀的 URI（wsh://conn/path）
	rel   string // zip 内相对路径
	depth int
}

type zipWalkResult struct {
	fileCount  int
	totalBytes int64
	skipped    int
}

func handleStreamDir(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		http.Error(w, "path is required", http.StatusBadRequest)
		return
	}
	archiveName := r.URL.Query().Get("name")
	if err := streamDirArchive(r.Context(), w, path, archiveName); err != nil {
		log.Printf("stream-dir error path=%q err=%v\n", path, err)
	}
}

func sanitizeArchiveName(name string, fallback string) string {
	clean := func(in string) string {
		in = strings.TrimSpace(in)
		in = strings.ReplaceAll(in, "\\", "_")
		in = strings.ReplaceAll(in, "/", "_")
		in = strings.Map(func(r rune) rune {
			if r < 0x20 || r == 0x7f {
				return -1
			}
			return r
		}, in)
		in = strings.Trim(in, ". ")
		return in
	}
	out := clean(name)
	if out == "" {
		out = clean(fallback)
	}
	if out == "" {
		out = "archive"
	}
	if !strings.HasSuffix(strings.ToLower(out), ".zip") {
		out += ".zip"
	}
	return out
}

func streamDirArchive(ctx context.Context, w http.ResponseWriter, rootUri string, archiveName string) error {
	// 打包下载是流式的（可能持续几分钟）：先清掉 http.Server 的 WriteTimeout（21s），
	// 否则大目录 zip 会在第 21 秒被掐断，Chromium 侧表现为下载失败/文件损坏。
	if err := http.NewResponseController(w).SetWriteDeadline(time.Time{}); err != nil {
		log.Printf("stream-dir: cannot clear write deadline: %v\n", err)
	}
	fileInfo, err := wshfs.Stat(ctx, rootUri)
	if err != nil {
		log.Printf("stream-dir stat-error path=%q err=%v\n", rootUri, err)
		http.Error(w, fmt.Sprintf("cannot stat directory: %v", err), http.StatusInternalServerError)
		return nil
	}
	if fileInfo == nil || fileInfo.NotFound {
		http.Error(w, fmt.Sprintf("file not found: %q", rootUri), http.StatusNotFound)
		return nil
	}
	if !fileInfo.IsDir {
		http.Error(w, fmt.Sprintf("not a directory: %q", rootUri), http.StatusBadRequest)
		return nil
	}
	baseName := fileInfo.Name
	if baseName == "" || baseName == "." || baseName == ".." {
		baseName = "folder"
	}
	archiveName = sanitizeArchiveName(archiveName, baseName)

	// 中文/空格名文件名：同时给出 filename*，避免浏览器存成乱码
	asciiName := strings.Map(func(r rune) rune {
		if r >= 0x20 && r < 0x7f && r != '"' {
			return r
		}
		return '_'
	}, archiveName)
	w.Header().Set(ContentTypeHeaderKey, "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`,
		asciiName, url.PathEscape(archiveName)))
	w.Header().Set("Cache-Control", CacheControlHeaderNoCache)
	w.WriteHeader(http.StatusOK)

	startTime := time.Now()
	zw := zip.NewWriter(w)
	result, walkErr := writeDirToZip(ctx, zw, rootUri, baseName)
	closeErr := zw.Close()
	if walkErr != nil && ctx.Err() == nil {
		log.Printf("stream-dir walk-error path=%q err=%v\n", rootUri, walkErr)
	}
	if closeErr != nil && ctx.Err() == nil {
		log.Printf("stream-dir close-error path=%q err=%v\n", rootUri, closeErr)
	}
	log.Printf("stream-dir done path=%q archive=%q files=%d bytes=%d skipped=%d took=%v\n",
		rootUri, archiveName, result.fileCount, result.totalBytes, result.skipped, time.Since(startTime))
	return nil
}

func writeDirToZip(ctx context.Context, zw *zip.Writer, rootUri string, rootName string) (zipWalkResult, error) {
	var result zipWalkResult
	stack := []zipDirItem{{uri: rootUri, rel: rootName, depth: 0}}
	for len(stack) > 0 {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		item := stack[len(stack)-1]
		stack = stack[:len(stack)-1]

		// 注意：FileListOpts.All 是「递归遍历」开关（远程侧已禁用），这里必须用普通 readdir，
		// 递归由我们自己用显式栈控制（才能跳过符号链接 + 记录 zip 内相对路径）。
		entries, listErr := wshfs.ListEntries(ctx, item.uri, &wshrpc.FileListOpts{})
		if listErr != nil {
			result.skipped++
			log.Printf("stream-dir list-failed uri=%q err=%v\n", item.uri, listErr)
			continue
		}
		if len(entries) == 0 {
			// 空目录也要在归档里留下条目，否则解压后目录消失
			if _, err := zw.Create(item.rel + "/"); err != nil {
				return result, err
			}
		}
		for _, ent := range entries {
			name := ent.Name
			if name == "" {
				name = path.Base(strings.ReplaceAll(ent.Path, "\\", "/"))
			}
			if name == "" || name == "." || name == ".." || strings.Contains(name, "/") {
				result.skipped++
				continue
			}
			childUri := strings.TrimSuffix(item.uri, "/") + "/" + name
			rel := item.rel + "/" + name
			if ent.IsDir {
				if item.depth+1 > maxZipDepth {
					result.skipped++
					log.Printf("stream-dir depth-limit uri=%q\n", childUri)
					continue
				}
				stack = append(stack, zipDirItem{uri: childUri, rel: rel, depth: item.depth + 1})
				continue
			}
			if ent.Mode&os.ModeSymlink != 0 {
				result.skipped++
				continue
			}
			if result.fileCount >= maxZipFileCount || result.totalBytes >= maxZipTotalBytes {
				result.skipped++
				log.Printf("stream-dir size-limit reached uri=%q files=%d bytes=%d\n", item.uri, result.fileCount, result.totalBytes)
				continue
			}
			written, err := addFileToZip(ctx, zw, rel, childUri, ent.Mode, ent.ModTime)
			result.fileCount++
			result.totalBytes += written
			if err != nil {
				result.skipped++
				log.Printf("stream-dir file-skipped uri=%q err=%v\n", childUri, err)
			}
		}
	}
	return result, nil
}

func addFileToZip(ctx context.Context, zw *zip.Writer, relName string, fileUri string, mode os.FileMode, modTimeMs int64) (int64, error) {
	hdr := &zip.FileHeader{
		Name:   relName,
		Method: zip.Deflate,
	}
	if modTimeMs > 0 {
		hdr.Modified = time.UnixMilli(modTimeMs)
	}
	hdr.SetMode(mode)

	entryWriter, err := zw.CreateHeader(hdr)
	if err != nil {
		return 0, fmt.Errorf("create zip entry: %w", err)
	}
	reader, fileInfo, err := openFileStream(ctx, fileUri, "")
	if err != nil {
		return 0, fmt.Errorf("open stream: %w", err)
	}
	defer reader.Close()
	if fileInfo == nil || fileInfo.NotFound {
		return 0, fmt.Errorf("file not found")
	}
	if fileInfo.IsDir {
		return 0, fmt.Errorf("path is a directory")
	}
	written, err := io.Copy(entryWriter, reader)
	if err != nil {
		return written, fmt.Errorf("copy data: %w", err)
	}
	return written, nil
}
