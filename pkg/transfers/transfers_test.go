// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

package transfers

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

type fakeConfig struct {
	s Settings
}

func (f *fakeConfig) GetTransferSettings() Settings { return f.s }

type fakeBackend struct {
	mu          sync.Mutex
	files       map[string][]byte
	entries     map[string][]*wshrpc.FileInfo
	archive     map[string][]byte
	failChunkAt int64
	failTimes   int
	deleted     []string
	chunkCalls  int
	chunkDelay  time.Duration
}

func newFakeBackend() *fakeBackend {
	return &fakeBackend{
		files:   make(map[string][]byte),
		entries: make(map[string][]*wshrpc.FileInfo),
		archive: make(map[string][]byte),
	}
}

func (f *fakeBackend) Stat(ctx context.Context, uri string) (*wshrpc.FileInfo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if data, ok := f.files[uri]; ok {
		name := filepath.Base(strings.SplitN(strings.TrimPrefix(uri, "wsh://"), "/", 2)[1])
		return &wshrpc.FileInfo{Path: uri, Name: name, Size: int64(len(data)), ModTime: 1000, IsDir: false}, nil
	}
	for key := range f.files {
		if strings.HasPrefix(key, strings.TrimSuffix(uri, "/")+"/") {
			name := filepath.Base(strings.SplitN(strings.TrimPrefix(uri, "wsh://"), "/", 2)[1])
			return &wshrpc.FileInfo{Path: uri, Name: name, Size: -1, ModTime: 1000, IsDir: true}, nil
		}
	}
	if _, ok := f.entries[uri]; ok {
		name := filepath.Base(strings.TrimPrefix(uri, "wsh://"))
		return &wshrpc.FileInfo{Path: uri, Name: name, Size: -1, ModTime: 1000, IsDir: true}, nil
	}
	return &wshrpc.FileInfo{Path: uri, NotFound: true}, nil
}

func (f *fakeBackend) Chunk(ctx context.Context, uri string, offset int64, size int) ([]byte, int64, int64, error) {
	f.mu.Lock()
	f.chunkCalls++
	if f.failTimes > 0 && offset >= f.failChunkAt && offset < f.failChunkAt+int64(size) {
		f.failTimes--
		f.mu.Unlock()
		return nil, 0, 0, errors.New("simulated network error")
	}
	data, ok := f.files[uri]
	archive, isArchive := f.archive[uri]
	f.mu.Unlock()
	if isArchive {
		data = archive
		ok = true
	}
	if !ok {
		return nil, 0, 0, errors.New("not found")
	}
	end := offset + int64(size)
	if end > int64(len(data)) {
		end = int64(len(data))
	}
	if offset > int64(len(data)) {
		return nil, int64(len(data)), 1000, nil
	}
	chunk := append([]byte(nil), data[offset:end]...)
	if f.chunkDelay > 0 {
		time.Sleep(f.chunkDelay)
	}
	return chunk, int64(len(data)), 1000, nil
}

func (f *fakeBackend) ListEntries(ctx context.Context, uri string) ([]*wshrpc.FileInfo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.entries[uri], nil
}

func (f *fakeBackend) ArchiveDir(ctx context.Context, uri string) (*wshrpc.CommandRemoteFolderArchiveRtnData, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if data, ok := f.archive[uri]; ok {
		return &wshrpc.CommandRemoteFolderArchiveRtnData{ArchivePath: "/tmp/remote.tar.gz", Size: int64(len(data))}, nil
	}
	return nil, errors.New("no archive")
}

func (f *fakeBackend) Delete(ctx context.Context, data wshrpc.CommandDeleteFileData) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deleted = append(f.deleted, data.Path)
	delete(f.files, data.Path)
	if data.Recursive {
		prefix := strings.TrimSuffix(data.Path, "/") + "/"
		for key := range f.files {
			if strings.HasPrefix(key, prefix) {
				delete(f.files, key)
			}
		}
	}
	return nil
}

func (f *fakeBackend) Mkdir(ctx context.Context, uri string) error {
	return nil
}

func (f *fakeBackend) WriteChunk(ctx context.Context, uri string, offset int64, data []byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	existing := f.files[uri]
	if offset == 0 {
		existing = nil
	}
	end := offset + int64(len(data))
	if int64(len(existing)) < end {
		existing = append(existing, make([]byte, end-int64(len(existing)))...)
	}
	copy(existing[offset:], data)
	f.files[uri] = existing
	return nil
}

func (f *fakeBackend) Move(ctx context.Context, srcUri string, destUri string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if data, ok := f.files[srcUri]; ok {
		if _, exists := f.files[destUri]; exists {
			return errors.New("destination already exists")
		}
		f.files[destUri] = data
		delete(f.files, srcUri)
		return nil
	}
	srcPrefix := strings.TrimSuffix(srcUri, "/") + "/"
	destPrefix := strings.TrimSuffix(destUri, "/") + "/"
	type movedFile struct {
		dst  string
		data []byte
	}
	var moved []movedFile
	for key, data := range f.files {
		if strings.HasPrefix(key, srcPrefix) {
			moved = append(moved, movedFile{dst: destPrefix + strings.TrimPrefix(key, srcPrefix), data: append([]byte(nil), data...)})
		}
	}
	if len(moved) == 0 {
		return errors.New("source not found")
	}
	for _, mf := range moved {
		if _, exists := f.files[mf.dst]; exists {
			return errors.New("destination already exists")
		}
	}
	for _, mf := range moved {
		f.files[mf.dst] = mf.data
	}
	for key := range f.files {
		if strings.HasPrefix(key, srcPrefix) {
			delete(f.files, key)
		}
	}
	return nil
}

func (f *fakeBackend) ExtractArchive(ctx context.Context, archiveUri string, destUri string) error {
	f.mu.Lock()
	data, ok := f.files[archiveUri]
	f.mu.Unlock()
	if !ok {
		return errors.New("archive not found")
	}
	gzReader, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return err
	}
	defer gzReader.Close()
	tr := tar.NewReader(gzReader)
	destPrefix := strings.TrimSuffix(destUri, "/")
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		name := strings.TrimPrefix(hdr.Name, "./")
		if name == "" || name == "." || hdr.Typeflag != tar.TypeReg {
			continue
		}
		content, err := io.ReadAll(tr)
		if err != nil {
			return err
		}
		f.mu.Lock()
		f.files[destPrefix+"/"+name] = content
		f.mu.Unlock()
	}
	return nil
}

func waitForState(t *testing.T, m *Manager, id string, want string, timeout time.Duration) *wshrpc.TransferTaskStatus {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		for _, task := range m.ListTasks() {
			if task.Id == id && task.State == want {
				return task
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for task %s state %s; current=%+v", id, want, m.ListTasks())
	return nil
}

func TestSanitizeAndPaths(t *testing.T) {
	if got := SanitizePathSegment(`a<b>c:d"e/f\g|h?i*j`); strings.ContainsAny(got, `<>:"/\|?*`) {
		t.Fatalf("unsafe chars remain: %q", got)
	}
	if got := SanitizePathSegment("CON.txt"); !strings.HasPrefix(got, "_") {
		t.Fatalf("reserved name not escaped: %q", got)
	}
	if got := SanitizePathSegment("  .. "); got != "download" {
		t.Fatalf("unexpected fallback: %q", got)
	}
	tmp := t.TempDir()
	dest := filepath.Join(tmp, "file.txt")
	if err := os.WriteFile(dest, []byte("x"), 0644); err != nil {
		t.Fatal(err)
	}
	if got := UniquePath(dest, false); got != filepath.Join(tmp, "file (1).txt") {
		t.Fatalf("unexpected unique path: %q", got)
	}
	dir := ComputeDownloadDir(tmp, true, true, "user@host:22", time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC))
	if !strings.HasSuffix(dir, filepath.Join("user@host_22", "20260102-030405")) {
		t.Fatalf("unexpected dir: %q", dir)
	}
}

func TestExtractTarGzRejectsTraversal(t *testing.T) {
	var buf bytes.Buffer
	gzw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gzw)
	payload := []byte("bad")
	if err := tw.WriteHeader(&tar.Header{Name: "../evil.txt", Mode: 0644, Size: int64(len(payload)), Typeflag: tar.TypeReg}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(payload); err != nil {
		t.Fatal(err)
	}
	tw.Close()
	gzw.Close()
	tmp := t.TempDir()
	archive := filepath.Join(tmp, "a.tar.gz")
	if err := os.WriteFile(archive, buf.Bytes(), 0644); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(tmp, "out")
	if err := os.MkdirAll(dest, 0755); err != nil {
		t.Fatal(err)
	}
	if err := extractTarGz(archive, dest); err == nil {
		t.Fatal("expected traversal error")
	}
	if _, err := os.Stat(filepath.Join(tmp, "evil.txt")); err == nil {
		t.Fatal("traversal file should not exist")
	}
}

func TestManagerFileDownloadConflictAndRename(t *testing.T) {
	tmp := t.TempDir()
	saveDir := filepath.Join(tmp, "Downloads")
	backend := newFakeBackend()
	big := bytes.Repeat([]byte("abcdef0123456789"), 200000) // ~3.2MB -> multiple 1MB chunks
	uri := "wsh://user@host/home/big.bin"
	backend.files[uri] = big
	cfg := &fakeConfig{s: Settings{SavePath: saveDir, Conflict: "ask", MaxConcurrent: 2}}
	m := NewManager(backend, cfg, nil)
	ctx := context.Background()

	// pre-create destination to trigger conflict decision (no timestamp/group)
	if err := os.MkdirAll(saveDir, 0755); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(saveDir, "big.bin")
	if err := os.WriteFile(existing, []byte("old"), 0644); err != nil {
		t.Fatal(err)
	}
	rtn, err := m.StartDownload(ctx, wshrpc.CommandTransferStartDownloadData{Uri: uri, Conn: "user@host", Name: "big.bin"})
	if err != nil {
		t.Fatal(err)
	}
	if rtn.NeedDecision != "conflict" {
		t.Fatalf("expected conflict decision, got %+v", rtn)
	}
	rtn, err = m.StartDownload(ctx, wshrpc.CommandTransferStartDownloadData{Uri: uri, Conn: "user@host", Name: "big.bin", ConflictOverride: "rename"})
	if err != nil {
		t.Fatal(err)
	}
	if rtn.Task == nil {
		t.Fatalf("expected task, got %+v", rtn)
	}
	done := waitForState(t, m, rtn.Task.Id, StateDone, 5*time.Second)
	if done.Loaded != int64(len(big)) || done.Total != int64(len(big)) {
		t.Fatalf("unexpected progress: %+v", done)
	}
	got, err := os.ReadFile(filepath.Join(saveDir, "big (1).bin"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, big) {
		t.Fatal("downloaded content mismatch")
	}
	old, err := os.ReadFile(existing)
	if err != nil || string(old) != "old" {
		t.Fatalf("existing file should be untouched")
	}
}

func TestManagerPauseResumeAndRetry(t *testing.T) {
	tmp := t.TempDir()
	backend := newFakeBackend()
	payload := bytes.Repeat([]byte("0123456789"), 250000) // 2.5MB
	uri := "wsh://user@host/tmp/data.bin"
	backend.files[uri] = payload
	backend.chunkDelay = 60 * time.Millisecond
	cfg := &fakeConfig{s: Settings{SavePath: tmp, Conflict: "rename", MaxConcurrent: 1}}
	m := NewManager(backend, cfg, nil)
	ctx := context.Background()
	rtn, err := m.StartDownload(ctx, wshrpc.CommandTransferStartDownloadData{Uri: uri, Conn: "user@host", Name: "data.bin"})
	if err != nil || rtn.Task == nil {
		t.Fatalf("start failed: %v %+v", err, rtn)
	}
	taskId := rtn.Task.Id
	waitForState(t, m, taskId, StateRunning, 2*time.Second)
	if err := m.Pause(taskId); err != nil {
		t.Fatal(err)
	}
	waitForState(t, m, taskId, StatePaused, 2*time.Second)
	if err := m.Resume(taskId); err != nil {
		t.Fatal(err)
	}
	waitForState(t, m, taskId, StateDone, 5*time.Second)
	got, err := os.ReadFile(filepath.Join(tmp, "data.bin"))
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("pause/resume content mismatch: %v", err)
	}

	// retry after simulated chunk failure
	backend.mu.Lock()
	backend.failChunkAt = ChunkSize
	backend.failTimes = 3
	backend.mu.Unlock()
	rtn2, err := m.StartDownload(ctx, wshrpc.CommandTransferStartDownloadData{Uri: uri, Conn: "user@host", Name: "data.bin"})
	if err != nil || rtn2.Task == nil {
		t.Fatalf("start2 failed: %v %+v", err, rtn2)
	}
	failed := waitForState(t, m, rtn2.Task.Id, StateFailed, 5*time.Second)
	if failed.Error == "" {
		t.Fatal("expected error message")
	}
	if err := m.Retry(rtn2.Task.Id); err != nil {
		t.Fatal(err)
	}
	waitForState(t, m, rtn2.Task.Id, StateDone, 5*time.Second)
	got2, err := os.ReadFile(filepath.Join(tmp, "data (1).bin"))
	if err != nil || !bytes.Equal(got2, payload) {
		t.Fatalf("retry content mismatch: %v", err)
	}
}

func TestManagerPlainDirDownload(t *testing.T) {
	tmp := t.TempDir()
	backend := newFakeBackend()
	root := "wsh://user@host/home/proj"
	backend.entries[root] = []*wshrpc.FileInfo{
		{Name: "a.txt", Path: root + "/a.txt", Size: 3, ModTime: 1000, IsDir: false},
		{Name: "sub", Path: root + "/sub", IsDir: true, Mode: os.ModeDir, ModTime: 1000},
	}
	backend.entries[root+"/sub"] = []*wshrpc.FileInfo{
		{Name: "b.txt", Path: root + "/sub/b.txt", Size: 4, ModTime: 1000, IsDir: false},
	}
	backend.files[root+"/a.txt"] = []byte("abc")
	backend.files[root+"/sub/b.txt"] = []byte("defg")
	cfg := &fakeConfig{s: Settings{SavePath: tmp, Conflict: "rename", CompressFolders: false, MaxConcurrent: 2}}
	m := NewManager(backend, cfg, nil)
	rtn, err := m.StartDownload(context.Background(), wshrpc.CommandTransferStartDownloadData{Uri: root, Conn: "user@host", Name: "proj", IsDir: true})
	if err != nil || rtn.Task == nil {
		t.Fatalf("start failed: %v %+v", err, rtn)
	}
	waitForState(t, m, rtn.Task.Id, StateDone, 5*time.Second)
	if got, err := os.ReadFile(filepath.Join(tmp, "proj", "a.txt")); err != nil || string(got) != "abc" {
		t.Fatalf("a.txt mismatch: %v %q", err, got)
	}
	if got, err := os.ReadFile(filepath.Join(tmp, "proj", "sub", "b.txt")); err != nil || string(got) != "defg" {
		t.Fatalf("b.txt mismatch: %v %q", err, got)
	}
}

func makeTarGzBytes(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gzw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gzw)
	for name, content := range files {
		if err := tw.WriteHeader(&tar.Header{Name: "./" + name, Mode: 0644, Size: int64(len(content)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(tw, content); err != nil {
			t.Fatal(err)
		}
	}
	tw.Close()
	gzw.Close()
	return buf.Bytes()
}

func TestManagerCompressedDirDownload(t *testing.T) {
	if _, err := os.Stat("/usr/bin/tar"); err != nil {
		// archive is faked; no need for system tar
	}
	tmp := t.TempDir()
	backend := newFakeBackend()
	root := "wsh://user@host/home/assets"
	backend.entries[root] = []*wshrpc.FileInfo{{Name: "x.txt", Path: root + "/x.txt", Size: 5, ModTime: 1000}}
	archiveBytes := makeTarGzBytes(t, map[string]string{"x.txt": "hello", "nested/y.txt": "world"})
	backend.archive[root] = archiveBytes
	archiveUri := wshfsFormatUriForTest("user@host", "/tmp/remote.tar.gz")
	backend.files[archiveUri] = archiveBytes
	cfg := &fakeConfig{s: Settings{SavePath: tmp, Conflict: "overwrite", CompressFolders: true, MaxConcurrent: 1}}
	m := NewManager(backend, cfg, nil)
	rtn, err := m.StartDownload(context.Background(), wshrpc.CommandTransferStartDownloadData{Uri: root, Conn: "user@host", Name: "assets", IsDir: true})
	if err != nil || rtn.Task == nil {
		t.Fatalf("start failed: %v %+v", err, rtn)
	}
	waitForState(t, m, rtn.Task.Id, StateDone, 5*time.Second)
	if got, err := os.ReadFile(filepath.Join(tmp, "assets", "x.txt")); err != nil || string(got) != "hello" {
		t.Fatalf("x.txt mismatch: %v %q", err, got)
	}
	if got, err := os.ReadFile(filepath.Join(tmp, "assets", "nested", "y.txt")); err != nil || string(got) != "world" {
		t.Fatalf("y.txt mismatch: %v %q", err, got)
	}
	backend.mu.Lock()
	deletedCount := len(backend.deleted)
	backend.mu.Unlock()
	if deletedCount == 0 {
		t.Fatal("expected remote temp archive cleanup")
	}
}

func wshfsFormatUriForTest(conn string, p string) string {
	return "wsh://" + conn + "/" + p
}

func TestManagerUploadChunkedWithConflict(t *testing.T) {
	tmp := t.TempDir()
	localPath := filepath.Join(tmp, "payload.bin")
	payload := bytes.Repeat([]byte("upload-chunk-"), 200000) // ~2.6MB
	if err := os.WriteFile(localPath, payload, 0644); err != nil {
		t.Fatal(err)
	}
	backend := newFakeBackend()
	destUri := "wsh://user@host//home/dir/sub/payload.bin"
	backend.files[destUri] = []byte("old")
	cfg := &fakeConfig{s: Settings{SavePath: tmp, Conflict: "ask", UploadConflict: "ask", MaxConcurrent: 2}}
	m := NewManager(backend, cfg, nil)
	ctx := context.Background()
	rtn, err := m.StartUpload(ctx, wshrpc.CommandTransferStartUploadData{
		Conn:      "user@host",
		DestDir:   "/home/dir",
		RelPath:   "sub/payload.bin",
		LocalPath: localPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	if rtn.NeedDecision != "conflict" {
		t.Fatalf("expected conflict decision, got %+v", rtn)
	}
	rtn, err = m.StartUpload(ctx, wshrpc.CommandTransferStartUploadData{
		Conn:             "user@host",
		DestDir:          "/home/dir",
		RelPath:          "sub/payload.bin",
		LocalPath:        localPath,
		ConflictOverride: "overwrite",
	})
	if err != nil || rtn.Task == nil {
		t.Fatalf("start upload failed: %v %+v", err, rtn)
	}
	waitForState(t, m, rtn.Task.Id, StateDone, 5*time.Second)
	backend.mu.Lock()
	got := append([]byte(nil), backend.files[destUri]...)
	backend.mu.Unlock()
	if !bytes.Equal(got, payload) {
		t.Fatalf("uploaded content mismatch: got %d bytes, want %d", len(got), len(payload))
	}

	// second upload with rename and zero-byte file
	rtn2, err := m.StartUpload(ctx, wshrpc.CommandTransferStartUploadData{
		Conn: "user@host", DestDir: "/home/dir", RelPath: "sub/payload.bin",
		LocalPath: localPath, ConflictOverride: "rename",
	})
	if err != nil || rtn2.Task == nil {
		t.Fatalf("start rename upload failed: %v %+v", err, rtn2)
	}
	waitForState(t, m, rtn2.Task.Id, StateDone, 5*time.Second)
	backend.mu.Lock()
	gotRenamed := append([]byte(nil), backend.files["wsh://user@host//home/dir/sub/payload (1).bin"]...)
	backend.mu.Unlock()
	if !bytes.Equal(gotRenamed, payload) {
		t.Fatal("renamed upload content mismatch")
	}
	emptyPath := filepath.Join(tmp, "empty.txt")
	if err := os.WriteFile(emptyPath, nil, 0644); err != nil {
		t.Fatal(err)
	}
	rtn3, err := m.StartUpload(ctx, wshrpc.CommandTransferStartUploadData{
		Conn: "user@host", DestDir: "/home/dir", RelPath: "empty.txt", LocalPath: emptyPath, ConflictOverride: "overwrite",
	})
	if err != nil || rtn3.Task == nil {
		t.Fatalf("start empty upload failed: %v %+v", err, rtn3)
	}
	waitForState(t, m, rtn3.Task.Id, StateDone, 5*time.Second)
	backend.mu.Lock()
	lenEmpty := len(backend.files["wsh://user@host//home/dir/empty.txt"])
	backend.mu.Unlock()
	if lenEmpty != 0 {
		t.Fatalf("expected empty uploaded file, got %d bytes", lenEmpty)
	}
}

func TestManagerUploadDirCompressedAndPlain(t *testing.T) {
	tmp := t.TempDir()
	srcDir := filepath.Join(tmp, "folder")
	if err := os.MkdirAll(filepath.Join(srcDir, "sub"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(srcDir, "a.txt"), []byte("alpha"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(srcDir, "sub", "b.txt"), []byte("bravo"), 0644); err != nil {
		t.Fatal(err)
	}

	// compressed upload (tar.gz + remote extract + staging move)
	backend := newFakeBackend()
	cfg := &fakeConfig{s: Settings{SavePath: tmp, Conflict: "ask", UploadConflict: "ask", CompressFolders: true, MaxConcurrent: 1}}
	m := NewManager(backend, cfg, nil)
	rtn, err := m.StartUploadDir(context.Background(), wshrpc.CommandTransferStartUploadDirData{
		Conn: "user@host", DestDir: "/home/dir", RelPath: "folder", LocalDir: srcDir, ConflictOverride: "overwrite",
	})
	if err != nil || rtn.Task == nil {
		t.Fatalf("start upload dir failed: %v %+v", err, rtn)
	}
	waitForState(t, m, rtn.Task.Id, StateDone, 5*time.Second)
	backend.mu.Lock()
	gotA := string(backend.files["wsh://user@host//home/dir/folder/a.txt"])
	gotB := string(backend.files["wsh://user@host//home/dir/folder/sub/b.txt"])
	backend.mu.Unlock()
	if gotA != "alpha" || gotB != "bravo" {
		t.Fatalf("compressed dir upload mismatch: %q %q", gotA, gotB)
	}

	// plain file-by-file upload
	cfg.s.CompressFolders = false
	backend2 := newFakeBackend()
	m2 := NewManager(backend2, cfg, nil)
	rtn2, err := m2.StartUploadDir(context.Background(), wshrpc.CommandTransferStartUploadDirData{
		Conn: "user@host", DestDir: "/home/dir", RelPath: "folder2", LocalDir: srcDir, ConflictOverride: "overwrite",
	})
	if err != nil || rtn2.Task == nil {
		t.Fatalf("start plain upload dir failed: %v %+v", err, rtn2)
	}
	waitForState(t, m2, rtn2.Task.Id, StateDone, 5*time.Second)
	backend2.mu.Lock()
	gotA2 := string(backend2.files["wsh://user@host//home/dir/folder2/a.txt"])
	gotB2 := string(backend2.files["wsh://user@host//home/dir/folder2/sub/b.txt"])
	backend2.mu.Unlock()
	if gotA2 != "alpha" || gotB2 != "bravo" {
		t.Fatalf("plain dir upload mismatch: %q %q", gotA2, gotB2)
	}
}

func TestManagerTaskPersistenceAndInterruptedRecovery(t *testing.T) {
	tmp := t.TempDir()
	persistPath := filepath.Join(tmp, "transfers.json")
	backend := newFakeBackend()
	uri := "wsh://user@host/home/keep.txt"
	backend.files[uri] = []byte("persisted")
	cfg := &fakeConfig{s: Settings{SavePath: tmp, Conflict: "rename", UploadConflict: "ask", CompressFolders: false, MaxConcurrent: 2}}
	m := NewManagerWithPersist(backend, cfg, nil, persistPath)
	rtn, err := m.StartDownload(context.Background(), wshrpc.CommandTransferStartDownloadData{Uri: uri, Conn: "user@host", Name: "keep.txt"})
	if err != nil || rtn.Task == nil {
		t.Fatalf("start failed: %v %+v", err, rtn)
	}
	waitForState(t, m, rtn.Task.Id, StateDone, 5*time.Second)

	// simulate a task that was running when the app quit
	data, err := os.ReadFile(persistPath)
	if err != nil {
		t.Fatal(err)
	}
	var arr []persistedTask
	if err := json.Unmarshal(data, &arr); err != nil {
		t.Fatal(err)
	}
	arr = append(arr, persistedTask{
		Id: "tx-interrupted", Kind: KindDownload, ItemKind: ItemKindFile, State: StateRunning,
		Name: "partial.bin", SourceUri: "wsh://user@host/home/partial.bin", DestPath: filepath.Join(tmp, "partial.bin"),
		Conn: "user@host", Total: 100, Loaded: 50, StartedAt: 10, UpdatedAt: 20,
	})
	encoded, _ := json.Marshal(arr)
	if err := os.WriteFile(persistPath, encoded, 0644); err != nil {
		t.Fatal(err)
	}

	m2 := NewManagerWithPersist(backend, cfg, nil, persistPath)
	tasks := m2.ListTasks()
	if len(tasks) != 2 {
		t.Fatalf("expected 2 persisted tasks, got %d", len(tasks))
	}
	var gotDone, gotInterrupted *wshrpc.TransferTaskStatus
	for _, task := range tasks {
		if task.Id == rtn.Task.Id {
			gotDone = task
		}
		if task.Id == "tx-interrupted" {
			gotInterrupted = task
		}
	}
	if gotDone == nil || gotDone.State != StateDone {
		t.Fatalf("expected persisted done task, got %+v", gotDone)
	}
	if gotInterrupted == nil || gotInterrupted.State != StateFailed || gotInterrupted.Error == "" {
		t.Fatalf("expected interrupted task marked failed, got %+v", gotInterrupted)
	}
}
