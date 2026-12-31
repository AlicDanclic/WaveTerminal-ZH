// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

package transfers

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"log"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/remote/fileshare/wshfs"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

const (
	ChunkSize        = 1 * 1024 * 1024
	maxZipFileCount  = 100000
	maxZipTotalBytes = int64(8) << 30
)

func (m *Manager) executeDownload(ctx context.Context, t *Task) error {
	if t.ItemKind == ItemKindDir {
		return m.executeDirDownload(ctx, t)
	}
	return m.executeFileDownload(ctx, t)
}

func (m *Manager) executeFileDownload(ctx context.Context, t *Task) error {
	if err := os.MkdirAll(filepath.Dir(t.DestPath), 0755); err != nil {
		return fmt.Errorf("cannot create destination directory: %w", err)
	}
	partPath := t.DestPath + ".part"
	_ = os.Remove(partPath)
	err := m.downloadChunksToFile(ctx, t, t.SourceUri, partPath, t.Total, 0, t.remoteModTime, func(loaded int64) {
		m.reportProgress(t, loaded, 0)
	})
	if err != nil {
		_ = os.Remove(partPath)
		return err
	}
	if err := finalizeFile(partPath, t.DestPath, t.overwrite, 0, t.remoteModTime); err != nil {
		_ = os.Remove(partPath)
		return err
	}
	return nil
}

// downloadChunksToFile copies total bytes from sourceUri into localPath using 1MB chunks.
// baseLoaded is the progress offset when transferring one file inside a directory task.
func (m *Manager) downloadChunksToFile(ctx context.Context, t *Task, sourceUri string, localPath string, total int64, baseLoaded int64, expectedModTime int64, onProgress func(loaded int64)) error {
	file, err := os.OpenFile(localPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
	if err != nil {
		return fmt.Errorf("cannot create local file %q: %w", localPath, err)
	}
	defer file.Close()

	offset := int64(0)
	if total < 0 {
		total = 0
	}
	for offset < total {
		if err := m.waitIfPaused(ctx, t); err != nil {
			return err
		}
		if ctx.Err() != nil {
			return context.Canceled
		}
		chunkLen := int64(ChunkSize)
		if remaining := total - offset; remaining < chunkLen {
			chunkLen = remaining
		}
		data, fileSize, modTime, err := m.fetchChunkWithRetry(ctx, sourceUri, offset, int(chunkLen))
		if err != nil {
			return err
		}
		if fileSize != total {
			return fmt.Errorf("source file changed during transfer (size %d, expected %d)", fileSize, total)
		}
		if expectedModTime > 0 && modTime > 0 && modTime != expectedModTime {
			return fmt.Errorf("source file was modified during transfer")
		}
		if int64(len(data)) != chunkLen {
			return fmt.Errorf("short read at offset %d: got %d bytes, expected %d", offset, len(data), chunkLen)
		}
		if _, err := file.WriteAt(data, offset); err != nil {
			return fmt.Errorf("cannot write to %q: %w", localPath, err)
		}
		offset += int64(len(data))
		if onProgress != nil {
			onProgress(baseLoaded + offset)
		}
	}
	return nil
}

func (m *Manager) fetchChunkWithRetry(ctx context.Context, sourceUri string, offset int64, size int) ([]byte, int64, int64, error) {
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		if ctx.Err() != nil {
			return nil, 0, 0, context.Canceled
		}
		data, fileSize, modTime, err := m.backend.Chunk(ctx, sourceUri, offset, size)
		if err == nil && len(data) == size {
			return data, fileSize, modTime, nil
		}
		if err == nil {
			lastErr = fmt.Errorf("short chunk at offset %d: got %d of %d bytes", offset, len(data), size)
		} else {
			lastErr = err
		}
		if attempt < 2 {
			delay := time.Duration(attempt+1) * 300 * time.Millisecond
			select {
			case <-ctx.Done():
				return nil, 0, 0, context.Canceled
			case <-time.After(delay):
			}
		}
	}
	return nil, 0, 0, lastErr
}

func finalizeFile(partPath string, destPath string, overwrite bool, mode os.FileMode, modTime int64) error {
	if existsInfo, err := os.Stat(destPath); err == nil {
		if existsInfo.IsDir() {
			return fmt.Errorf("destination is a directory: %q", destPath)
		}
		if !overwrite {
			return fmt.Errorf("destination already exists: %q", destPath)
		}
		if err := os.Remove(destPath); err != nil {
			return fmt.Errorf("cannot replace destination %q: %w", destPath, err)
		}
	}
	if mode != 0 {
		_ = os.Chmod(partPath, mode.Perm())
	}
	if modTime > 0 {
		mt := time.UnixMilli(modTime)
		_ = os.Chtimes(partPath, mt, mt)
	}
	if err := os.Rename(partPath, destPath); err != nil {
		return fmt.Errorf("cannot move file into place %q: %w", destPath, err)
	}
	return nil
}

func finalizeDir(stagingDir string, destPath string, overwrite bool) error {
	if PathExists(destPath) {
		if !overwrite {
			return fmt.Errorf("destination already exists: %q", destPath)
		}
		if err := os.RemoveAll(destPath); err != nil {
			return fmt.Errorf("cannot replace destination directory %q: %w", destPath, err)
		}
	}
	if err := os.Rename(stagingDir, destPath); err != nil {
		return fmt.Errorf("cannot move directory into place %q: %w", destPath, err)
	}
	return nil
}

func (m *Manager) executeDirDownload(ctx context.Context, t *Task) error {
	if err := m.waitIfPaused(ctx, t); err != nil {
		return err
	}
	if t.compress {
		err := m.executeCompressedDir(ctx, t)
		if err == nil {
			return nil
		}
		if ctx.Err() != nil {
			return err
		}
		log.Printf("transfer: compressed dir failed, falling back to file-by-file: %v\n", err)
		// make sure partial archive is cleaned up before fallback
		_ = os.Remove(t.DestPath + ".part")
	}
	return m.executePlainDir(ctx, t)
}

func (m *Manager) executeCompressedDir(ctx context.Context, t *Task) error {
	parent := filepath.Dir(t.DestPath)
	if err := os.MkdirAll(parent, 0755); err != nil {
		return fmt.Errorf("cannot create destination directory: %w", err)
	}
	archive, err := m.backend.ArchiveDir(ctx, t.SourceUri)
	if err != nil {
		return err
	}
	remoteArchiveUri := wshfs.FormatUri(t.Conn, archive.ArchivePath)
	defer func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if delErr := m.backend.Delete(cleanupCtx, wshrpc.CommandDeleteFileData{Path: remoteArchiveUri}); delErr != nil {
			log.Printf("transfer: failed to delete remote temp archive %q: %v\n", remoteArchiveUri, delErr)
		}
	}()

	total := archive.Size
	m.setTaskTotals(t, total, 0)
	baseName := SanitizePathSegment(filepath.Base(t.DestPath))
	partPath := filepath.Join(parent, "."+baseName+".archive-"+shortTaskId(t.Id)+".part")
	_ = os.Remove(partPath)
	err = m.downloadChunksToFile(ctx, t, remoteArchiveUri, partPath, total, 0, 0, func(loaded int64) {
		m.reportProgress(t, loaded, 0)
	})
	if err != nil {
		_ = os.Remove(partPath)
		return err
	}

	stagingDir, err := os.MkdirTemp(parent, ".waveterm-extract-*")
	if err != nil {
		_ = os.Remove(partPath)
		return fmt.Errorf("cannot create extraction directory: %w", err)
	}
	moved := false
	defer func() {
		if !moved {
			_ = os.RemoveAll(stagingDir)
		}
	}()
	if err := extractTarGz(partPath, stagingDir); err != nil {
		_ = os.Remove(partPath)
		return err
	}
	_ = os.Remove(partPath)
	if err := finalizeDir(stagingDir, t.DestPath, t.overwrite); err != nil {
		return err
	}
	moved = true
	return nil
}

type walkDirEntry struct {
	rel     string
	mode    os.FileMode
	modTime int64
}

type walkFileEntry struct {
	rel     string
	uri     string
	size    int64
	modTime int64
	mode    os.FileMode
}

func walkRemoteDir(ctx context.Context, backend Backend, rootUri string) ([]walkDirEntry, []walkFileEntry, int64, error) {
	var dirs []walkDirEntry
	var files []walkFileEntry
	var total int64
	type stackItem struct {
		uri string
		rel string
	}
	stack := []stackItem{{uri: rootUri, rel: ""}}
	for len(stack) > 0 {
		if ctx.Err() != nil {
			return nil, nil, 0, context.Canceled
		}
		item := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		entries, err := backend.ListEntries(ctx, item.uri)
		if err != nil {
			return nil, nil, 0, fmt.Errorf("cannot list directory %q: %w", item.uri, err)
		}
		for _, ent := range entries {
			if ent == nil {
				continue
			}
			name := ent.Name
			if name == "" {
				name = path.Base(strings.ReplaceAll(ent.Path, "\\", "/"))
			}
			if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\") {
				continue
			}
			rel := name
			if item.rel != "" {
				rel = item.rel + "/" + name
			}
			childUri := strings.TrimSuffix(item.uri, "/") + "/" + name
			if ent.Mode&os.ModeSymlink != 0 {
				continue
			}
			if ent.IsDir {
				dirs = append(dirs, walkDirEntry{rel: rel, mode: ent.Mode, modTime: ent.ModTime})
				stack = append(stack, stackItem{uri: childUri, rel: rel})
				continue
			}
			size := ent.Size
			if size < 0 {
				size = 0
			}
			if len(files) >= maxZipFileCount || total+size > maxZipTotalBytes {
				return nil, nil, 0, fmt.Errorf("directory exceeds transfer limits (%d files, %d bytes)", maxZipFileCount, maxZipTotalBytes)
			}
			files = append(files, walkFileEntry{rel: rel, uri: childUri, size: size, modTime: ent.ModTime, mode: ent.Mode})
			total += size
		}
	}
	return dirs, files, total, nil
}

func (m *Manager) executePlainDir(ctx context.Context, t *Task) error {
	parent := filepath.Dir(t.DestPath)
	if err := os.MkdirAll(parent, 0755); err != nil {
		return fmt.Errorf("cannot create destination directory: %w", err)
	}
	dirs, files, total, err := walkRemoteDir(ctx, m.backend, t.SourceUri)
	if err != nil {
		return err
	}
	m.setTaskTotals(t, total, len(files))

	// clean leftover staging directories from an interrupted previous attempt
	if stale, globErr := filepath.Glob(filepath.Join(parent, ".waveterm-dir-"+shortTaskId(t.Id)+"-*")); globErr == nil {
		for _, stalePath := range stale {
			_ = os.RemoveAll(stalePath)
		}
	}
	stagingDir, err := os.MkdirTemp(parent, ".waveterm-dir-"+shortTaskId(t.Id)+"-*")
	if err != nil {
		return fmt.Errorf("cannot create staging directory: %w", err)
	}
	moved := false
	defer func() {
		if !moved {
			_ = os.RemoveAll(stagingDir)
		}
	}()

	for _, dirEnt := range dirs {
		target := filepath.Join(stagingDir, filepath.FromSlash(dirEnt.rel))
		if err := os.MkdirAll(target, 0755); err != nil {
			return fmt.Errorf("cannot create directory %q: %w", dirEnt.rel, err)
		}
	}

	var accum int64
	filesDone := 0
	for idx, fileEnt := range files {
		if err := m.waitIfPaused(ctx, t); err != nil {
			return err
		}
		localPath := filepath.Join(stagingDir, filepath.FromSlash(fileEnt.rel))
		if err := os.MkdirAll(filepath.Dir(localPath), 0755); err != nil {
			return fmt.Errorf("cannot create directory for %q: %w", fileEnt.rel, err)
		}
		baseLoaded := accum
		doneCount := filesDone
		err := m.downloadChunksToFile(ctx, t, fileEnt.uri, localPath, fileEnt.size, baseLoaded, fileEnt.modTime, func(loaded int64) {
			m.reportProgress(t, loaded, doneCount)
		})
		if err != nil {
			return fmt.Errorf("failed to download %q: %w", fileEnt.rel, err)
		}
		accum += fileEnt.size
		filesDone = idx + 1
		m.reportProgress(t, accum, filesDone)
	}

	if err := finalizeDir(stagingDir, t.DestPath, t.overwrite); err != nil {
		return err
	}
	moved = true
	return nil
}

func (m *Manager) setTaskTotals(t *Task, total int64, filesTotal int) {
	m.mu.Lock()
	t.Total = total
	t.FilesTotal = filesTotal
	t.UpdatedAt = time.Now().UnixMilli()
	snap := t.snapshotLocked()
	m.mu.Unlock()
	m.publish(wshrpc.TransferEventData{Task: snap})
}

func shortTaskId(id string) string {
	id = strings.TrimPrefix(id, "tx-")
	if len(id) > 8 {
		id = id[:8]
	}
	if id == "" {
		id = "task"
	}
	return SanitizePathSegment(id)
}

// extractTarGz extracts a tar.gz archive into destDir, rejecting path traversal.
func extractTarGz(archivePath string, destDir string) error {
	file, err := os.Open(archivePath)
	if err != nil {
		return fmt.Errorf("cannot open archive: %w", err)
	}
	defer file.Close()
	gzReader, err := gzip.NewReader(file)
	if err != nil {
		return fmt.Errorf("cannot read gzip archive: %w", err)
	}
	defer gzReader.Close()
	tr := tar.NewReader(gzReader)
	destAbs, err := filepath.Abs(destDir)
	if err != nil {
		return err
	}
	var extracted int64
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return fmt.Errorf("cannot read tar archive: %w", err)
		}
		name := filepath.ToSlash(hdr.Name)
		name = strings.TrimPrefix(name, "./")
		name = strings.TrimPrefix(name, "/")
		if name == "" || name == "." {
			continue
		}
		clean := path.Clean(name)
		if clean == ".." || strings.HasPrefix(clean, "../") || path.IsAbs(clean) {
			return fmt.Errorf("unsafe archive entry %q", hdr.Name)
		}
		target := filepath.Join(destAbs, filepath.FromSlash(clean))
		if !strings.HasPrefix(target, destAbs+string(filepath.Separator)) && target != destAbs {
			return fmt.Errorf("unsafe archive entry %q", hdr.Name)
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0755); err != nil {
				return fmt.Errorf("cannot create directory %q: %w", clean, err)
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
				return fmt.Errorf("cannot create directory for %q: %w", clean, err)
			}
			perm := os.FileMode(hdr.Mode).Perm()
			if perm == 0 {
				perm = 0644
			}
			out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
			if err != nil {
				return fmt.Errorf("cannot create file %q: %w", clean, err)
			}
			written, copyErr := io.Copy(out, tr)
			closeErr := out.Close()
			if copyErr != nil {
				return fmt.Errorf("cannot extract file %q: %w", clean, copyErr)
			}
			if closeErr != nil {
				return fmt.Errorf("cannot close extracted file %q: %w", clean, closeErr)
			}
			extracted += written
			if extracted > maxZipTotalBytes {
				return fmt.Errorf("archive exceeds extraction size limit")
			}
			if hdr.ModTime.Unix() > 0 {
				mt := hdr.ModTime
				_ = os.Chtimes(target, mt, mt)
			}
		case tar.TypeSymlink, tar.TypeLink:
			// Skip links for safety: they can escape the extraction directory.
		}
	}
	return nil
}
