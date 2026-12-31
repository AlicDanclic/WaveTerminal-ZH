// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

package transfers

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/remote/fileshare/wshfs"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

func isDirAlreadyExistsError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "already exists") && strings.Contains(msg, "directory")
}

func (m *Manager) ensureRemoteDir(ctx context.Context, uri string) error {
	if err := m.backend.Mkdir(ctx, uri); err != nil && !isDirAlreadyExistsError(err) {
		return fmt.Errorf("cannot create remote directory: %w", err)
	}
	return nil
}

func (m *Manager) executeUpload(ctx context.Context, t *Task) error {
	localInfo, err := os.Stat(t.localPath)
	if err != nil {
		return fmt.Errorf("cannot stat local file: %w", err)
	}
	if localInfo.IsDir() {
		return fmt.Errorf("cannot upload directory %q as a file", t.localPath)
	}
	total := localInfo.Size()
	if total != t.Total {
		m.setTaskTotals(t, total, 0)
	}
	parentRaw := path.Dir(strings.ReplaceAll(t.DestPath, "\\", "/"))
	if err := m.ensureRemoteDir(ctx, wshfs.FormatUri(t.Conn, parentRaw)); err != nil {
		return err
	}
	tempRaw := strings.TrimRight(parentRaw, "/") + "/.waveterm-upload-" + shortTaskId(t.Id) + ".part"
	tempUri := wshfs.FormatUri(t.Conn, tempRaw)

	completed := false
	defer func() {
		if completed {
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = m.backend.Delete(cleanupCtx, wshrpc.CommandDeleteFileData{Path: tempUri})
	}()

	err = m.uploadLocalFileToRemote(ctx, t, t.localPath, tempUri, total, 0, func(loaded int64) {
		m.reportProgress(t, loaded, 0)
	})
	if err != nil {
		return err
	}
	if err := m.finalizeUploadFile(ctx, t, tempUri); err != nil {
		return err
	}
	completed = true
	return nil
}

func (m *Manager) uploadLocalFileToRemote(ctx context.Context, t *Task, localPath string, remoteUri string, total int64, baseLoaded int64, onProgress func(loaded int64)) error {
	file, err := os.Open(localPath)
	if err != nil {
		return fmt.Errorf("cannot open local file: %w", err)
	}
	defer file.Close()
	if total <= 0 {
		if err := m.writeChunkWithRetry(ctx, remoteUri, 0, []byte{}); err != nil {
			return err
		}
		if onProgress != nil {
			onProgress(baseLoaded)
		}
		return nil
	}
	offset := int64(0)
	buf := make([]byte, ChunkSize)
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
		n, readErr := file.ReadAt(buf[:int(chunkLen)], offset)
		if readErr != nil && readErr != io.EOF {
			return fmt.Errorf("cannot read local file: %w", readErr)
		}
		if int64(n) != chunkLen {
			return fmt.Errorf("local file changed during upload (short read at offset %d)", offset)
		}
		if err := m.writeChunkWithRetry(ctx, remoteUri, offset, buf[:int(chunkLen)]); err != nil {
			return err
		}
		offset += chunkLen
		if onProgress != nil {
			onProgress(baseLoaded + offset)
		}
	}
	return nil
}

func (m *Manager) finalizeUploadFile(ctx context.Context, t *Task, tempUri string) error {
	if t.overwrite {
		finfo, statErr := m.backend.Stat(ctx, t.uploadDestUri)
		if statErr != nil {
			return fmt.Errorf("cannot stat remote destination: %w", statErr)
		}
		if finfo != nil && !finfo.NotFound {
			if err := m.backend.Delete(ctx, wshrpc.CommandDeleteFileData{Path: t.uploadDestUri}); err != nil {
				return fmt.Errorf("cannot replace remote file: %w", err)
			}
		}
	}
	if err := m.backend.Move(ctx, tempUri, t.uploadDestUri); err != nil {
		return fmt.Errorf("cannot finalize remote upload: %w", err)
	}
	return nil
}

func (m *Manager) finalizeUploadDir(ctx context.Context, t *Task, stagingUri string) error {
	if t.overwrite {
		finfo, statErr := m.backend.Stat(ctx, t.uploadDestUri)
		if statErr != nil {
			return fmt.Errorf("cannot stat remote destination: %w", statErr)
		}
		if finfo != nil && !finfo.NotFound {
			if err := m.backend.Delete(ctx, wshrpc.CommandDeleteFileData{Path: t.uploadDestUri, Recursive: true}); err != nil {
				return fmt.Errorf("cannot replace remote directory: %w", err)
			}
		}
	}
	if err := m.backend.Move(ctx, stagingUri, t.uploadDestUri); err != nil {
		return fmt.Errorf("cannot finalize remote directory upload: %w", err)
	}
	return nil
}

func (m *Manager) writeChunkWithRetry(ctx context.Context, uri string, offset int64, data []byte) error {
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		if ctx.Err() != nil {
			return context.Canceled
		}
		err := m.backend.WriteChunk(ctx, uri, offset, data)
		if err == nil {
			return nil
		}
		lastErr = err
		if attempt < 2 {
			delay := time.Duration(attempt+1) * 300 * time.Millisecond
			select {
			case <-ctx.Done():
				return context.Canceled
			case <-time.After(delay):
			}
		}
	}
	return lastErr
}

func (m *Manager) executeUploadDir(ctx context.Context, t *Task) error {
	if err := m.waitIfPaused(ctx, t); err != nil {
		return err
	}
	if t.compress {
		err := m.executeCompressedUploadDir(ctx, t)
		if err == nil {
			return nil
		}
		if ctx.Err() != nil {
			return err
		}
		log.Printf("transfer: compressed dir upload failed, falling back to file-by-file: %v\n", err)
	}
	return m.executePlainUploadDir(ctx, t)
}

func (m *Manager) executeCompressedUploadDir(ctx context.Context, t *Task) error {
	archivePath, size, err := createLocalTarGz(ctx, t.localPath)
	if err != nil {
		return err
	}
	defer os.Remove(archivePath)
	m.setTaskTotals(t, size, 0)

	parentRaw := path.Dir(strings.ReplaceAll(t.DestPath, "\\", "/"))
	if err := m.ensureRemoteDir(ctx, wshfs.FormatUri(t.Conn, parentRaw)); err != nil {
		return err
	}
	prefix := strings.TrimRight(parentRaw, "/")
	tempArchiveRaw := prefix + "/.waveterm-upload-dir-" + shortTaskId(t.Id) + ".tar.gz"
	stagingRaw := prefix + "/.waveterm-upload-dir-" + shortTaskId(t.Id) + ".part"
	tempArchiveUri := wshfs.FormatUri(t.Conn, tempArchiveRaw)
	stagingUri := wshfs.FormatUri(t.Conn, stagingRaw)

	moved := false
	defer func() {
		if moved {
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = m.backend.Delete(cleanupCtx, wshrpc.CommandDeleteFileData{Path: tempArchiveUri})
		_ = m.backend.Delete(cleanupCtx, wshrpc.CommandDeleteFileData{Path: stagingUri, Recursive: true})
	}()

	err = m.uploadLocalFileToRemote(ctx, t, archivePath, tempArchiveUri, size, 0, func(loaded int64) {
		m.reportProgress(t, loaded, 0)
	})
	if err != nil {
		return err
	}
	_ = m.backend.Delete(ctx, wshrpc.CommandDeleteFileData{Path: stagingUri, Recursive: true})
	if err := m.backend.ExtractArchive(ctx, tempArchiveUri, stagingUri); err != nil {
		return err
	}
	_ = m.backend.Delete(ctx, wshrpc.CommandDeleteFileData{Path: tempArchiveUri})
	if err := m.finalizeUploadDir(ctx, t, stagingUri); err != nil {
		return err
	}
	moved = true
	return nil
}

type localUploadDirEntry struct {
	rel string
}

type localUploadFileEntry struct {
	rel       string
	localPath string
	size      int64
}

func walkLocalDir(ctx context.Context, root string) ([]localUploadDirEntry, []localUploadFileEntry, int64, error) {
	var dirs []localUploadDirEntry
	var files []localUploadFileEntry
	var total int64
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return context.Canceled
		}
		if p == root {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		relNative, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		rel := filepath.ToSlash(relNative)
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if d.IsDir() {
			dirs = append(dirs, localUploadDirEntry{rel: rel})
			return nil
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		size := info.Size()
		if len(files) >= maxZipFileCount || total+size > maxZipTotalBytes {
			return fmt.Errorf("directory exceeds transfer limits (%d files, %d bytes)", maxZipFileCount, maxZipTotalBytes)
		}
		files = append(files, localUploadFileEntry{rel: rel, localPath: p, size: size})
		total += size
		return nil
	})
	if err != nil {
		return nil, nil, 0, err
	}
	return dirs, files, total, nil
}

func (m *Manager) executePlainUploadDir(ctx context.Context, t *Task) error {
	dirs, files, total, err := walkLocalDir(ctx, t.localPath)
	if err != nil {
		return err
	}
	m.setTaskTotals(t, total, len(files))

	parentRaw := path.Dir(strings.ReplaceAll(t.DestPath, "\\", "/"))
	if err := m.ensureRemoteDir(ctx, wshfs.FormatUri(t.Conn, parentRaw)); err != nil {
		return err
	}
	prefix := strings.TrimRight(parentRaw, "/")
	stagingRaw := prefix + "/.waveterm-upload-dir-" + shortTaskId(t.Id) + ".part"
	stagingUri := wshfs.FormatUri(t.Conn, stagingRaw)
	_ = m.backend.Delete(ctx, wshrpc.CommandDeleteFileData{Path: stagingUri, Recursive: true})

	moved := false
	defer func() {
		if moved {
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = m.backend.Delete(cleanupCtx, wshrpc.CommandDeleteFileData{Path: stagingUri, Recursive: true})
	}()

	if err := m.ensureRemoteDir(ctx, stagingUri); err != nil {
		return err
	}
	for _, dirEnt := range dirs {
		dirUri := wshfs.FormatUri(t.Conn, strings.TrimRight(stagingRaw, "/")+"/"+dirEnt.rel)
		if err := m.ensureRemoteDir(ctx, dirUri); err != nil {
			return err
		}
	}

	var accum int64
	filesDone := 0
	for idx, fileEnt := range files {
		if err := m.waitIfPaused(ctx, t); err != nil {
			return err
		}
		remoteUri := wshfs.FormatUri(t.Conn, strings.TrimRight(stagingRaw, "/")+"/"+fileEnt.rel)
		baseLoaded := accum
		doneCount := filesDone
		err := m.uploadLocalFileToRemote(ctx, t, fileEnt.localPath, remoteUri, fileEnt.size, baseLoaded, func(loaded int64) {
			m.reportProgress(t, loaded, doneCount)
		})
		if err != nil {
			return fmt.Errorf("failed to upload %q: %w", fileEnt.rel, err)
		}
		accum += fileEnt.size
		filesDone = idx + 1
		m.reportProgress(t, accum, filesDone)
	}
	if err := m.finalizeUploadDir(ctx, t, stagingUri); err != nil {
		return err
	}
	moved = true
	return nil
}

func createLocalTarGz(ctx context.Context, root string) (string, int64, error) {
	tmpFile, err := os.CreateTemp("", "waveterm-upload-*.tar.gz")
	if err != nil {
		return "", 0, fmt.Errorf("cannot create local archive: %w", err)
	}
	success := false
	defer func() {
		if !success {
			_ = os.Remove(tmpFile.Name())
		}
	}()

	gzw := gzip.NewWriter(tmpFile)
	tw := tar.NewWriter(gzw)

	walkErr := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return context.Canceled
		}
		if p == root {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		relNative, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		rel := filepath.ToSlash(relNative)
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if d.IsDir() {
			hdr := &tar.Header{
				Name:     rel + "/",
				Typeflag: tar.TypeDir,
				Mode:     0755,
				ModTime:  info.ModTime(),
			}
			return tw.WriteHeader(hdr)
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		hdr := &tar.Header{
			Name:     rel,
			Typeflag: tar.TypeReg,
			Mode:     int64(info.Mode().Perm()),
			Size:     info.Size(),
			ModTime:  info.ModTime(),
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		file, err := os.Open(p)
		if err != nil {
			return err
		}
		n, copyErr := io.Copy(tw, file)
		closeErr := file.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
		if n != info.Size() {
			return fmt.Errorf("file changed while archiving %q", rel)
		}
		return nil
	})
	twCloseErr := tw.Close()
	gzCloseErr := gzw.Close()
	fileCloseErr := tmpFile.Close()
	if walkErr != nil {
		return "", 0, walkErr
	}
	if twCloseErr != nil {
		return "", 0, twCloseErr
	}
	if gzCloseErr != nil {
		return "", 0, gzCloseErr
	}
	if fileCloseErr != nil {
		return "", 0, fileCloseErr
	}
	info, err := os.Stat(tmpFile.Name())
	if err != nil {
		return "", 0, err
	}
	success = true
	return tmpFile.Name(), info.Size(), nil
}
