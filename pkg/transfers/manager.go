// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

package transfers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/remote/connparse"
	"github.com/wavetermdev/waveterm/pkg/remote/fileshare/wshfs"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

const (
	KindDownload = "download"
	KindUpload   = "upload"
	ItemKindFile = "file"
	ItemKindDir  = "dir"

	StateWaiting  = "waiting"
	StateRunning  = "running"
	StatePaused   = "paused"
	StateDone     = "done"
	StateFailed   = "failed"
	StateCanceled = "canceled"
)

// Settings is the resolved download/transfer configuration.
type Settings struct {
	SavePath                  string
	AskEachTime               bool
	Conflict                  string
	GroupByServer             bool
	AddTimestamp              bool
	AutoRemoveCompleted       bool
	UploadConflict            string
	UploadAutoRemoveCompleted bool
	CompressFolders           bool
	MaxConcurrent             int
}

type ConfigProvider interface {
	GetTransferSettings() Settings
}

type DefaultConfigProvider struct{}

func (DefaultConfigProvider) GetTransferSettings() Settings {
	settings := wconfig.GetWatcher().GetFullConfig().Settings
	s := Settings{
		SavePath:        settings.DownloadSavePath,
		Conflict:        settings.DownloadConflict,
		AskEachTime:     derefBool(settings.DownloadAskEachTime, false),
		GroupByServer:   derefBool(settings.DownloadGroupByServer, false),
		AddTimestamp:    derefBool(settings.DownloadAddTimestamp, false),
		CompressFolders: derefBool(settings.TransferCompressFolders, true),
	}
	s.AutoRemoveCompleted = derefBool(settings.DownloadAutoRemoveCompleted, false)
	s.UploadConflict = settings.UploadConflict
	s.UploadAutoRemoveCompleted = derefBool(settings.UploadAutoRemoveCompleted, false)
	s.MaxConcurrent = int(derefInt64(settings.TransferMaxConcurrent, 2))
	if s.Conflict == "" {
		s.Conflict = "ask"
	}
	if s.UploadConflict == "" {
		s.UploadConflict = "ask"
	}
	if s.MaxConcurrent < 1 {
		s.MaxConcurrent = 2
	}
	return s
}

func derefBool(v *bool, fallback bool) bool {
	if v == nil {
		return fallback
	}
	return *v
}

func derefInt64(v *int64, fallback int64) int64 {
	if v == nil {
		return fallback
	}
	return *v
}

// Backend abstracts remote/local file operations so the transfer engine can be unit tested.
type Backend interface {
	Stat(ctx context.Context, uri string) (*wshrpc.FileInfo, error)
	Chunk(ctx context.Context, uri string, offset int64, size int) ([]byte, int64, int64, error)
	ListEntries(ctx context.Context, uri string) ([]*wshrpc.FileInfo, error)
	ArchiveDir(ctx context.Context, uri string) (*wshrpc.CommandRemoteFolderArchiveRtnData, error)
	Delete(ctx context.Context, data wshrpc.CommandDeleteFileData) error
	Mkdir(ctx context.Context, uri string) error
	WriteChunk(ctx context.Context, uri string, offset int64, data []byte) error
	Move(ctx context.Context, srcUri string, destUri string) error
	ExtractArchive(ctx context.Context, archiveUri string, destUri string) error
}

type DefaultBackend struct{}

func (DefaultBackend) Stat(ctx context.Context, uri string) (*wshrpc.FileInfo, error) {
	return wshfs.Stat(ctx, uri)
}

func (DefaultBackend) Chunk(ctx context.Context, uri string, offset int64, size int) ([]byte, int64, int64, error) {
	return wshfs.FileChunk(ctx, uri, offset, size)
}

func (DefaultBackend) ListEntries(ctx context.Context, uri string) ([]*wshrpc.FileInfo, error) {
	return wshfs.ListEntries(ctx, uri, &wshrpc.FileListOpts{})
}

func (DefaultBackend) ArchiveDir(ctx context.Context, uri string) (*wshrpc.CommandRemoteFolderArchiveRtnData, error) {
	return wshfs.ArchiveDir(ctx, uri)
}

func (DefaultBackend) Delete(ctx context.Context, data wshrpc.CommandDeleteFileData) error {
	return wshfs.Delete(ctx, data)
}

func (DefaultBackend) Mkdir(ctx context.Context, uri string) error {
	return wshfs.Mkdir(ctx, uri)
}

func (DefaultBackend) WriteChunk(ctx context.Context, uri string, offset int64, data []byte) error {
	return wshfs.WriteAt(ctx, uri, offset, data, offset == 0)
}

func (DefaultBackend) Move(ctx context.Context, srcUri string, destUri string) error {
	return wshfs.Move(ctx, wshrpc.CommandFileCopyData{
		SrcUri:  srcUri,
		DestUri: destUri,
		Opts:    &wshrpc.FileCopyOpts{},
	})
}

func (DefaultBackend) ExtractArchive(ctx context.Context, archiveUri string, destUri string) error {
	return wshfs.ExtractArchive(ctx, archiveUri, destUri)
}

// Task is the internal representation of a download task.
type Task struct {
	Id         string
	Kind       string
	ItemKind   string
	State      string
	Name       string
	SourceUri  string
	SourcePath string
	DestPath   string
	Conn       string
	Total      int64
	Loaded     int64
	FilesTotal int
	FilesDone  int
	Speed      int64
	Eta        int64
	Error      string
	StartedAt  int64
	UpdatedAt  int64

	remoteSize    int64
	remoteModTime int64
	overwrite     bool
	compress      bool
	remoteTemp    string
	partPath      string
	localPath     string
	uploadDestUri string
	ctx           context.Context
	cancel        context.CancelFunc

	lastSpeedLoaded int64
	lastSpeedTime   int64
	speedFloat      float64
	lastPublish     int64
}

func (t *Task) snapshotLocked() *wshrpc.TransferTaskStatus {
	return &wshrpc.TransferTaskStatus{
		Id:         t.Id,
		Kind:       t.Kind,
		ItemKind:   t.ItemKind,
		State:      t.State,
		Name:       t.Name,
		SourceUri:  t.SourceUri,
		SourcePath: t.SourcePath,
		DestPath:   t.DestPath,
		Conn:       t.Conn,
		Total:      t.Total,
		Loaded:     t.Loaded,
		FilesTotal: t.FilesTotal,
		FilesDone:  t.FilesDone,
		Speed:      t.Speed,
		Eta:        t.Eta,
		Error:      t.Error,
		StartedAt:  t.StartedAt,
		UpdatedAt:  t.UpdatedAt,
	}
}

type Publisher func(data wshrpc.TransferEventData)

func DefaultPublisher(data wshrpc.TransferEventData) {
	wps.Broker.Publish(wps.WaveEvent{
		Event: wps.Event_Transfer,
		Data:  data,
	})
}

type Manager struct {
	mu             sync.Mutex
	cond           *sync.Cond
	tasks          map[string]*Task
	queue          []string
	reserved       map[string]string
	uploadReserved map[string]string
	active         int

	backend     Backend
	cfg         ConfigProvider
	publish     Publisher
	persistPath string
	persistMu   sync.Mutex
}

func newManagerInternal(backend Backend, cfg ConfigProvider, publish Publisher, persistPath string) *Manager {
	if backend == nil {
		backend = DefaultBackend{}
	}
	if cfg == nil {
		cfg = DefaultConfigProvider{}
	}
	if publish == nil {
		publish = func(wshrpc.TransferEventData) {}
	}
	m := &Manager{
		tasks:          make(map[string]*Task),
		reserved:       make(map[string]string),
		uploadReserved: make(map[string]string),
		backend:        backend,
		cfg:            cfg,
		publish:        publish,
		persistPath:    persistPath,
	}
	m.cond = sync.NewCond(&m.mu)
	if persistPath != "" {
		m.loadPersisted()
	}
	go m.dispatchLoop()
	return m
}

func NewManager(backend Backend, cfg ConfigProvider, publish Publisher) *Manager {
	return newManagerInternal(backend, cfg, publish, "")
}

func NewManagerWithPersist(backend Backend, cfg ConfigProvider, publish Publisher, persistPath string) *Manager {
	return newManagerInternal(backend, cfg, publish, persistPath)
}

var (
	globalManager     *Manager
	globalManagerOnce sync.Once
)

func InitManager() *Manager {
	globalManagerOnce.Do(func() {
		persistPath := ""
		if dataDir := wavebase.GetWaveDataDir(); dataDir != "" {
			persistPath = filepath.Join(dataDir, "transfers.json")
		}
		globalManager = newManagerInternal(DefaultBackend{}, DefaultConfigProvider{}, DefaultPublisher, persistPath)
	})
	return globalManager
}

func GetManager() *Manager {
	return InitManager()
}

func (m *Manager) dispatchLoop() {
	for {
		m.mu.Lock()
		for len(m.queue) == 0 {
			m.cond.Wait()
		}
		maxConcurrent := m.cfg.GetTransferSettings().MaxConcurrent
		if maxConcurrent < 1 {
			maxConcurrent = 1
		}
		for m.active >= maxConcurrent {
			m.cond.Wait()
		}
		id := m.queue[0]
		m.queue = m.queue[1:]
		task := m.tasks[id]
		if task == nil || task.State != StateWaiting {
			m.mu.Unlock()
			continue
		}
		now := time.Now().UnixMilli()
		task.State = StateRunning
		task.UpdatedAt = now
		task.lastSpeedTime = 0
		task.lastSpeedLoaded = 0
		task.speedFloat = 0
		task.lastPublish = 0
		m.active++
		snap := task.snapshotLocked()
		m.mu.Unlock()

		m.publish(wshrpc.TransferEventData{Task: snap})
		m.persistTasks()

		go func(t *Task) {
			defer func() {
				m.mu.Lock()
				m.active--
				m.cond.Broadcast()
				m.mu.Unlock()
			}()
			m.runTask(t)
		}(task)
	}
}

func (m *Manager) runTask(t *Task) {
	ctx, cancel := context.WithCancel(context.Background())
	m.mu.Lock()
	t.ctx = ctx
	t.cancel = cancel
	m.mu.Unlock()
	defer cancel()

	var err error
	if t.Kind == KindUpload {
		if t.ItemKind == ItemKindDir {
			err = m.executeUploadDir(ctx, t)
		} else {
			err = m.executeUpload(ctx, t)
		}
	} else {
		err = m.executeDownload(ctx, t)
	}
	m.finishTask(t, err)
}

func (m *Manager) finishTask(t *Task, err error) {
	now := time.Now().UnixMilli()
	m.mu.Lock()
	if _, ok := m.tasks[t.Id]; !ok {
		m.mu.Unlock()
		return
	}
	prevState := t.State
	if err == nil {
		t.State = StateDone
		t.Loaded = t.Total
		t.Speed = 0
		t.Eta = 0
		t.Error = ""
	} else if prevState == StateCanceled || errors.Is(err, context.Canceled) {
		t.State = StateCanceled
		t.Speed = 0
		t.Eta = 0
		t.Error = ""
	} else {
		t.State = StateFailed
		t.Speed = 0
		t.Eta = 0
		t.Error = err.Error()
		log.Printf("transfer failed id=%s name=%q: %v\n", t.Id, t.Name, err)
	}
	t.UpdatedAt = now
	if m.reserved[t.DestPath] == t.Id {
		delete(m.reserved, t.DestPath)
	}
	if m.uploadReserved[t.DestPath] == t.Id {
		delete(m.uploadReserved, t.DestPath)
	}
	cfg := m.cfg.GetTransferSettings()
	removed := false
	autoRemove := cfg.AutoRemoveCompleted
	if t.Kind == KindUpload {
		autoRemove = cfg.UploadAutoRemoveCompleted
	}
	if t.State == StateDone && autoRemove {
		delete(m.tasks, t.Id)
		removed = true
	}
	var snap *wshrpc.TransferTaskStatus
	if !removed {
		snap = t.snapshotLocked()
	}
	m.mu.Unlock()
	if removed {
		m.publish(wshrpc.TransferEventData{RemovedTaskId: t.Id})
	} else {
		m.publish(wshrpc.TransferEventData{Task: snap})
	}
	m.persistTasks()
}

// waitIfPaused blocks while the task is paused. Returns context.Canceled if canceled.
func (m *Manager) waitIfPaused(ctx context.Context, t *Task) error {
	for {
		if ctx.Err() != nil {
			return context.Canceled
		}
		m.mu.Lock()
		cur := t.State
		if cur == StatePaused {
			m.cond.Wait()
			m.mu.Unlock()
			continue
		}
		m.mu.Unlock()
		if cur == StateCanceled {
			return context.Canceled
		}
		return nil
	}
}

// reportProgress updates bytes progress and publishes a throttled status event.
func (m *Manager) reportProgress(t *Task, loaded int64, filesDone int) {
	now := time.Now().UnixMilli()
	var snap *wshrpc.TransferTaskStatus
	m.mu.Lock()
	if t.State == StateCanceled {
		m.mu.Unlock()
		return
	}
	t.Loaded = loaded
	if filesDone > t.FilesDone {
		t.FilesDone = filesDone
	}
	if t.lastSpeedTime == 0 {
		t.lastSpeedLoaded = loaded
		t.lastSpeedTime = now
	} else {
		dt := float64(now-t.lastSpeedTime) / 1000.0
		if dt >= 0.1 {
			inst := float64(loaded-t.lastSpeedLoaded) / dt
			if inst < 0 {
				inst = 0
			}
			if t.speedFloat > 0 {
				t.speedFloat = t.speedFloat*0.65 + inst*0.35
			} else {
				t.speedFloat = inst
			}
			t.lastSpeedLoaded = loaded
			t.lastSpeedTime = now
		}
	}
	t.Speed = int64(t.speedFloat)
	if t.Speed > 0 && t.Total > loaded {
		t.Eta = (t.Total - loaded) / t.Speed
	} else {
		t.Eta = 0
	}
	t.UpdatedAt = now
	if now-t.lastPublish >= 150 || (t.Total > 0 && loaded >= t.Total) {
		t.lastPublish = now
		snap = t.snapshotLocked()
	}
	m.mu.Unlock()
	if snap != nil {
		m.publish(wshrpc.TransferEventData{Task: snap})
	}
}

func (m *Manager) snapshotTask(t *Task) *wshrpc.TransferTaskStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	return t.snapshotLocked()
}

// StartDownload resolves destination/conflict decisions and queues a download task.
func (m *Manager) StartDownload(ctx context.Context, data wshrpc.CommandTransferStartDownloadData) (*wshrpc.CommandTransferStartDownloadRtnData, error) {
	if strings.TrimSpace(data.Uri) == "" {
		return nil, errors.New("uri is required")
	}
	parsed, err := connparse.ParseURI(data.Uri)
	if err != nil {
		return nil, err
	}
	conn := data.Conn
	if conn == "" {
		conn = parsed.Host
	}
	if conn == "" {
		conn = wshrpc.LocalConnName
	}
	finfo, err := m.backend.Stat(ctx, data.Uri)
	if err != nil {
		return nil, err
	}
	if finfo == nil || finfo.NotFound {
		return nil, errors.New("source file not found")
	}
	isDir := finfo.IsDir
	if data.IsDir && !isDir {
		// trust stat result
		isDir = false
	}
	name := strings.TrimSpace(data.Name)
	if name == "" {
		name = finfo.Name
	}
	if name == "" {
		name = filepath.Base(strings.ReplaceAll(finfo.Path, "\\", "/"))
	}
	if name == "" || name == "." || name == "/" {
		name = "download"
	}
	cleanName := SanitizePathSegment(name)
	cfg := m.cfg.GetTransferSettings()

	var dest string
	if data.DestPath != "" {
		explicit := ExpandUserPath(data.DestPath)
		if isDir {
			dest = filepath.Join(explicit, cleanName)
		} else {
			dest = explicit
		}
	} else {
		dir := ComputeDownloadDir(cfg.SavePath, cfg.GroupByServer, cfg.AddTimestamp, conn, time.Now())
		dest = filepath.Join(dir, cleanName)
		if cfg.AskEachTime {
			return &wshrpc.CommandTransferStartDownloadRtnData{
				NeedDecision:  "savepath",
				SuggestedPath: dest,
				SuggestedName: cleanName,
			}, nil
		}
	}

	if conn == wshrpc.LocalConnName {
		if err := ensureNotLocalSourceDest(parsed.Path, dest, isDir); err != nil {
			return nil, err
		}
	}

	conflict := strings.TrimSpace(data.ConflictOverride)
	if conflict == "" {
		conflict = cfg.Conflict
	}
	if conflict == "" {
		conflict = "ask"
	}

	m.mu.Lock()
	exists := PathExists(dest) || m.reserved[dest] != ""
	overwrite := false
	switch conflict {
	case "overwrite":
		overwrite = true
	case "skip":
		if exists {
			m.mu.Unlock()
			return &wshrpc.CommandTransferStartDownloadRtnData{Skipped: true, SuggestedPath: dest}, nil
		}
	case "rename":
		if exists {
			dest = m.uniquePathLocked(dest, isDir)
		}
	case "ask":
		if exists {
			m.mu.Unlock()
			return &wshrpc.CommandTransferStartDownloadRtnData{
				NeedDecision:  "conflict",
				SuggestedPath: dest,
				SuggestedName: cleanName,
			}, nil
		}
	default:
		if exists {
			m.mu.Unlock()
			return &wshrpc.CommandTransferStartDownloadRtnData{
				NeedDecision:  "conflict",
				SuggestedPath: dest,
				SuggestedName: cleanName,
			}, nil
		}
	}
	if m.reserved[dest] != "" {
		// another active task already owns this path: always pick a distinct path
		// so concurrent transfers never write to the same .part file.
		dest = m.uniquePathLocked(dest, isDir)
	}

	now := time.Now().UnixMilli()
	t := &Task{
		Id:            "tx-" + uuid.NewString()[:12],
		Kind:          KindDownload,
		ItemKind:      ItemKindFile,
		State:         StateWaiting,
		Name:          name,
		SourceUri:     data.Uri,
		SourcePath:    finfo.Path,
		DestPath:      dest,
		Conn:          conn,
		Total:         finfo.Size,
		StartedAt:     now,
		UpdatedAt:     now,
		remoteSize:    finfo.Size,
		remoteModTime: finfo.ModTime,
		overwrite:     overwrite,
	}
	if isDir {
		t.ItemKind = ItemKindDir
		t.Total = 0
		t.compress = cfg.CompressFolders && conn != wshrpc.LocalConnName
	}
	m.tasks[t.Id] = t
	m.reserved[t.DestPath] = t.Id
	m.queue = append(m.queue, t.Id)
	snap := t.snapshotLocked()
	m.mu.Unlock()
	m.cond.Broadcast()

	m.publish(wshrpc.TransferEventData{Task: snap})
	m.persistTasks()
	return &wshrpc.CommandTransferStartDownloadRtnData{Task: snap}, nil
}

func (m *Manager) uniquePathLocked(dest string, isDir bool) string {
	dir := filepath.Dir(dest)
	base := filepath.Base(dest)
	ext := ""
	if !isDir {
		ext = filepath.Ext(base)
		base = strings.TrimSuffix(base, ext)
	}
	for i := 1; i < 1000; i++ {
		candidate := filepath.Join(dir, base+" ("+itoa(i)+")"+ext)
		if !PathExists(candidate) && m.reserved[candidate] == "" {
			return candidate
		}
	}
	return filepath.Join(dir, base+" (1000)"+ext)
}

func ensureNotLocalSourceDest(sourcePath string, dest string, isDir bool) error {
	if sourcePath == "" {
		return nil
	}
	src := ExpandUserPath(wavebaseExpandHomeSafe(sourcePath))
	dst := ExpandUserPath(dest)
	norm := func(p string) string {
		p = filepath.Clean(p)
		if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
			return strings.ToLower(p)
		}
		return p
	}
	srcN := norm(src)
	dstN := norm(dst)
	if srcN == dstN {
		return errors.New("source and destination are the same path")
	}
	if isDir {
		prefix := srcN + string(filepath.Separator)
		if strings.HasPrefix(dstN, prefix) {
			return errors.New("cannot download a local directory into itself")
		}
	}
	return nil
}

// wavebaseExpandHomeSafe mirrors wavebase.ExpandHomeDirSafe without importing extra helpers.
func wavebaseExpandHomeSafe(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, "~\\") {
		return ExpandUserPath(p)
	}
	return p
}

func cleanUploadRelPath(rel string) (string, error) {
	rel = strings.ReplaceAll(rel, "\\", "/")
	parts := strings.Split(rel, "/")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if part == "" || part == "." {
			continue
		}
		if part == ".." {
			return "", errors.New("invalid relative path")
		}
		out = append(out, SanitizePathSegment(part))
	}
	if len(out) == 0 {
		return "", errors.New("relative path is required")
	}
	return strings.Join(out, "/"), nil
}

func joinRemoteSlash(dir string, rel string) string {
	dir = strings.TrimRight(strings.ReplaceAll(dir, "\\", "/"), "/")
	rel = strings.TrimLeft(strings.ReplaceAll(rel, "\\", "/"), "/")
	if dir == "" {
		return rel
	}
	return dir + "/" + rel
}

func (m *Manager) uniqueRemoteUploadPath(ctx context.Context, conn string, destDir string, rel string) (string, string, error) {
	base := path.Base(rel)
	ext := path.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	parent := path.Dir(rel)
	for i := 1; i < 1000; i++ {
		newBase := stem + " (" + itoa(i) + ")" + ext
		newRel := newBase
		if parent != "." && parent != "" {
			newRel = parent + "/" + newBase
		}
		remotePath := joinRemoteSlash(destDir, newRel)
		destUri := wshfs.FormatUri(conn, remotePath)
		st, err := m.backend.Stat(ctx, destUri)
		if err != nil {
			return "", "", err
		}
		if st == nil || st.NotFound {
			return remotePath, destUri, nil
		}
	}
	return "", "", errors.New("too many conflicting files")
}

// StartUpload resolves destination conflicts and queues a backend chunked upload task.
func (m *Manager) StartUpload(ctx context.Context, data wshrpc.CommandTransferStartUploadData) (*wshrpc.CommandTransferStartUploadRtnData, error) {
	if strings.TrimSpace(data.LocalPath) == "" {
		return nil, errors.New("localpath is required")
	}
	if strings.TrimSpace(data.DestDir) == "" {
		return nil, errors.New("destdir is required")
	}
	localPath := ExpandUserPath(data.LocalPath)
	localInfo, err := os.Stat(localPath)
	if err != nil {
		return nil, fmt.Errorf("cannot stat local file: %w", err)
	}
	if localInfo.IsDir() {
		return nil, errors.New("uploading directories is not supported by this task")
	}
	relClean, err := cleanUploadRelPath(data.RelPath)
	if err != nil {
		if data.RelPath == "" {
			relClean = SanitizePathSegment(filepath.Base(localPath))
		} else {
			return nil, err
		}
	}
	conn := data.Conn
	if conn == "" {
		conn = wshrpc.LocalConnName
	}
	destDir := strings.ReplaceAll(data.DestDir, "\\", "/")
	remotePath := joinRemoteSlash(destDir, relClean)
	destUri := wshfs.FormatUri(conn, remotePath)
	cfg := m.cfg.GetTransferSettings()
	conflict := strings.TrimSpace(data.ConflictOverride)
	if conflict == "" {
		conflict = cfg.UploadConflict
	}
	if conflict == "" {
		conflict = "ask"
	}

	for attempt := 0; attempt < 6; attempt++ {
		finfo, err := m.backend.Stat(ctx, destUri)
		if err != nil {
			return nil, err
		}
		exists := finfo != nil && !finfo.NotFound
		overwrite := conflict == "overwrite"
		if exists {
			switch conflict {
			case "overwrite":
				overwrite = true
			case "skip":
				return &wshrpc.CommandTransferStartUploadRtnData{Skipped: true, SuggestedPath: remotePath}, nil
			case "rename":
				remotePath, destUri, err = m.uniqueRemoteUploadPath(ctx, conn, destDir, relClean)
				if err != nil {
					return nil, err
				}
				overwrite = false
			default:
				return &wshrpc.CommandTransferStartUploadRtnData{
					NeedDecision:  "conflict",
					SuggestedPath: remotePath,
					SuggestedName: path.Base(relClean),
				}, nil
			}
		}

		now := time.Now().UnixMilli()
		t := &Task{
			Id:            "tx-" + uuid.NewString()[:12],
			Kind:          KindUpload,
			ItemKind:      ItemKindFile,
			State:         StateWaiting,
			Name:          relClean,
			SourceUri:     localPath,
			SourcePath:    localPath,
			DestPath:      remotePath,
			Conn:          conn,
			Total:         localInfo.Size(),
			StartedAt:     now,
			UpdatedAt:     now,
			remoteModTime: localInfo.ModTime().UnixMilli(),
			overwrite:     overwrite,
			localPath:     localPath,
			uploadDestUri: destUri,
		}
		m.mu.Lock()
		if m.uploadReserved[remotePath] != "" {
			m.mu.Unlock()
			var uniqErr error
			remotePath, destUri, uniqErr = m.uniqueRemoteUploadPath(ctx, conn, destDir, relClean)
			if uniqErr != nil {
				return nil, uniqErr
			}
			conflict = "rename"
			continue
		}
		m.tasks[t.Id] = t
		m.uploadReserved[t.DestPath] = t.Id
		m.queue = append(m.queue, t.Id)
		snap := t.snapshotLocked()
		m.mu.Unlock()
		m.cond.Broadcast()
		m.publish(wshrpc.TransferEventData{Task: snap})
		m.persistTasks()
		return &wshrpc.CommandTransferStartUploadRtnData{Task: snap}, nil
	}
	return nil, errors.New("could not resolve upload destination")
}

func (m *Manager) uniqueRemoteUploadDirPath(ctx context.Context, conn string, destDir string, rel string) (string, string, error) {
	base := path.Base(rel)
	parent := path.Dir(rel)
	for i := 1; i < 1000; i++ {
		newBase := base + " (" + itoa(i) + ")"
		newRel := newBase
		if parent != "." && parent != "" {
			newRel = parent + "/" + newBase
		}
		remotePath := joinRemoteSlash(destDir, newRel)
		destUri := wshfs.FormatUri(conn, remotePath)
		st, err := m.backend.Stat(ctx, destUri)
		if err != nil {
			return "", "", err
		}
		if st == nil || st.NotFound {
			return remotePath, destUri, nil
		}
	}
	return "", "", errors.New("too many conflicting directories")
}

// StartUploadDir queues a backend folder upload (tar.gz-compressed when enabled).
func (m *Manager) StartUploadDir(ctx context.Context, data wshrpc.CommandTransferStartUploadDirData) (*wshrpc.CommandTransferStartUploadDirRtnData, error) {
	if strings.TrimSpace(data.LocalDir) == "" {
		return nil, errors.New("localdir is required")
	}
	if strings.TrimSpace(data.DestDir) == "" {
		return nil, errors.New("destdir is required")
	}
	localDir := ExpandUserPath(data.LocalDir)
	localInfo, err := os.Stat(localDir)
	if err != nil {
		return nil, fmt.Errorf("cannot stat local directory: %w", err)
	}
	if !localInfo.IsDir() {
		return nil, errors.New("localdir is not a directory")
	}
	relClean, err := cleanUploadRelPath(data.RelPath)
	if err != nil {
		if data.RelPath == "" {
			relClean = SanitizePathSegment(filepath.Base(localDir))
		} else {
			return nil, err
		}
	}
	conn := data.Conn
	if conn == "" {
		conn = wshrpc.LocalConnName
	}
	destDir := strings.ReplaceAll(data.DestDir, "\\", "/")
	remotePath := joinRemoteSlash(destDir, relClean)
	destUri := wshfs.FormatUri(conn, remotePath)
	cfg := m.cfg.GetTransferSettings()
	conflict := strings.TrimSpace(data.ConflictOverride)
	if conflict == "" {
		conflict = cfg.UploadConflict
	}
	if conflict == "" {
		conflict = "ask"
	}

	for attempt := 0; attempt < 6; attempt++ {
		finfo, err := m.backend.Stat(ctx, destUri)
		if err != nil {
			return nil, err
		}
		exists := finfo != nil && !finfo.NotFound
		overwrite := conflict == "overwrite"
		if exists {
			switch conflict {
			case "overwrite":
				overwrite = true
			case "skip":
				return &wshrpc.CommandTransferStartUploadDirRtnData{Skipped: true, SuggestedPath: remotePath}, nil
			case "rename":
				remotePath, destUri, err = m.uniqueRemoteUploadDirPath(ctx, conn, destDir, relClean)
				if err != nil {
					return nil, err
				}
				overwrite = false
			default:
				return &wshrpc.CommandTransferStartUploadDirRtnData{
					NeedDecision:  "conflict",
					SuggestedPath: remotePath,
					SuggestedName: path.Base(relClean),
				}, nil
			}
		}
		now := time.Now().UnixMilli()
		t := &Task{
			Id:            "tx-" + uuid.NewString()[:12],
			Kind:          KindUpload,
			ItemKind:      ItemKindDir,
			State:         StateWaiting,
			Name:          relClean,
			SourceUri:     localDir,
			SourcePath:    localDir,
			DestPath:      remotePath,
			Conn:          conn,
			StartedAt:     now,
			UpdatedAt:     now,
			overwrite:     overwrite,
			compress:      cfg.CompressFolders,
			localPath:     localDir,
			uploadDestUri: destUri,
		}
		m.mu.Lock()
		if m.uploadReserved[remotePath] != "" {
			m.mu.Unlock()
			var uniqErr error
			remotePath, destUri, uniqErr = m.uniqueRemoteUploadDirPath(ctx, conn, destDir, relClean)
			if uniqErr != nil {
				return nil, uniqErr
			}
			conflict = "rename"
			continue
		}
		m.tasks[t.Id] = t
		m.uploadReserved[t.DestPath] = t.Id
		m.queue = append(m.queue, t.Id)
		snap := t.snapshotLocked()
		m.mu.Unlock()
		m.cond.Broadcast()
		m.publish(wshrpc.TransferEventData{Task: snap})
		m.persistTasks()
		return &wshrpc.CommandTransferStartUploadDirRtnData{Task: snap}, nil
	}
	return nil, errors.New("could not resolve upload destination")
}

type persistedTask struct {
	Id            string `json:"id"`
	Kind          string `json:"kind"`
	ItemKind      string `json:"itemkind,omitempty"`
	State         string `json:"state"`
	Name          string `json:"name"`
	SourceUri     string `json:"sourceuri,omitempty"`
	SourcePath    string `json:"sourcepath,omitempty"`
	DestPath      string `json:"destpath,omitempty"`
	Conn          string `json:"conn,omitempty"`
	Total         int64  `json:"total,omitempty"`
	Loaded        int64  `json:"loaded,omitempty"`
	FilesTotal    int    `json:"filestotal,omitempty"`
	FilesDone     int    `json:"filesdone,omitempty"`
	Speed         int64  `json:"speed,omitempty"`
	Eta           int64  `json:"eta,omitempty"`
	Error         string `json:"error,omitempty"`
	StartedAt     int64  `json:"startedat"`
	UpdatedAt     int64  `json:"updatedat"`
	RemoteSize    int64  `json:"remotesize,omitempty"`
	RemoteModTime int64  `json:"remotemodtime,omitempty"`
	Overwrite     bool   `json:"overwrite,omitempty"`
	Compress      bool   `json:"compress,omitempty"`
	LocalPath     string `json:"localpath,omitempty"`
	UploadDestUri string `json:"uploaddesturi,omitempty"`
}

func (m *Manager) persistTasks() {
	if m.persistPath == "" {
		return
	}
	m.mu.Lock()
	arr := make([]persistedTask, 0, len(m.tasks))
	for _, t := range m.tasks {
		arr = append(arr, persistedTask{
			Id: t.Id, Kind: t.Kind, ItemKind: t.ItemKind, State: t.State, Name: t.Name,
			SourceUri: t.SourceUri, SourcePath: t.SourcePath, DestPath: t.DestPath, Conn: t.Conn,
			Total: t.Total, Loaded: t.Loaded, FilesTotal: t.FilesTotal, FilesDone: t.FilesDone,
			Speed: t.Speed, Eta: t.Eta, Error: t.Error, StartedAt: t.StartedAt, UpdatedAt: t.UpdatedAt,
			RemoteSize: t.remoteSize, RemoteModTime: t.remoteModTime, Overwrite: t.overwrite, Compress: t.compress,
			LocalPath: t.localPath, UploadDestUri: t.uploadDestUri,
		})
	}
	m.mu.Unlock()
	data, err := json.MarshalIndent(arr, "", "  ")
	if err != nil {
		log.Printf("transfer: cannot marshal persisted tasks: %v\n", err)
		return
	}
	m.persistMu.Lock()
	defer m.persistMu.Unlock()
	if err := os.MkdirAll(filepath.Dir(m.persistPath), 0755); err != nil {
		log.Printf("transfer: cannot create persist dir: %v\n", err)
		return
	}
	tmpPath := m.persistPath + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0644); err != nil {
		log.Printf("transfer: cannot write persisted tasks: %v\n", err)
		return
	}
	if err := os.Rename(tmpPath, m.persistPath); err != nil {
		log.Printf("transfer: cannot replace persisted tasks: %v\n", err)
	}
}

func (m *Manager) loadPersisted() {
	data, err := os.ReadFile(m.persistPath)
	if err != nil {
		if !os.IsNotExist(err) {
			log.Printf("transfer: cannot read persisted tasks: %v\n", err)
		}
		return
	}
	var arr []persistedTask
	if err := json.Unmarshal(data, &arr); err != nil {
		log.Printf("transfer: cannot parse persisted tasks: %v\n", err)
		return
	}
	now := time.Now().UnixMilli()
	m.mu.Lock()
	for _, pt := range arr {
		t := &Task{
			Id: pt.Id, Kind: pt.Kind, ItemKind: pt.ItemKind, State: pt.State, Name: pt.Name,
			SourceUri: pt.SourceUri, SourcePath: pt.SourcePath, DestPath: pt.DestPath, Conn: pt.Conn,
			Total: pt.Total, Loaded: pt.Loaded, FilesTotal: pt.FilesTotal, FilesDone: pt.FilesDone,
			Speed: pt.Speed, Eta: pt.Eta, Error: pt.Error, StartedAt: pt.StartedAt, UpdatedAt: pt.UpdatedAt,
			remoteSize: pt.RemoteSize, remoteModTime: pt.RemoteModTime, overwrite: pt.Overwrite, compress: pt.Compress,
			localPath: pt.LocalPath, uploadDestUri: pt.UploadDestUri,
		}
		if t.ItemKind == "" {
			t.ItemKind = ItemKindFile
		}
		if t.Kind == "" {
			t.Kind = KindDownload
		}
		if t.State == StateWaiting || t.State == StateRunning || t.State == StatePaused {
			t.State = StateFailed
			t.Error = "Transfer interrupted by application restart"
			t.Speed = 0
			t.Eta = 0
			t.UpdatedAt = now
		}
		m.tasks[t.Id] = t
		if t.State == StateFailed {
			if t.Kind == KindUpload {
				m.uploadReserved[t.DestPath] = t.Id
			} else {
				m.reserved[t.DestPath] = t.Id
			}
		}
	}
	m.mu.Unlock()
	m.persistTasks()
}

func (m *Manager) ListTasks() []*wshrpc.TransferTaskStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]*wshrpc.TransferTaskStatus, 0, len(m.tasks))
	for _, t := range m.tasks {
		out = append(out, t.snapshotLocked())
	}
	// newest first
	for i := 0; i < len(out); i++ {
		for j := i + 1; j < len(out); j++ {
			if out[j].StartedAt > out[i].StartedAt {
				out[i], out[j] = out[j], out[i]
			}
		}
	}
	return out
}

func (m *Manager) Pause(taskId string) error {
	m.mu.Lock()
	t := m.tasks[taskId]
	if t == nil {
		m.mu.Unlock()
		return errors.New("transfer not found")
	}
	if t.State != StateRunning {
		m.mu.Unlock()
		return errors.New("transfer is not running")
	}
	t.State = StatePaused
	t.Speed = 0
	t.Eta = 0
	t.UpdatedAt = time.Now().UnixMilli()
	snap := t.snapshotLocked()
	m.cond.Broadcast()
	m.mu.Unlock()
	m.publish(wshrpc.TransferEventData{Task: snap})
	m.persistTasks()
	return nil
}

func (m *Manager) Resume(taskId string) error {
	m.mu.Lock()
	t := m.tasks[taskId]
	if t == nil {
		m.mu.Unlock()
		return errors.New("transfer not found")
	}
	if t.State != StatePaused {
		m.mu.Unlock()
		return errors.New("transfer is not paused")
	}
	t.State = StateRunning
	t.UpdatedAt = time.Now().UnixMilli()
	t.lastSpeedTime = 0
	t.lastSpeedLoaded = t.Loaded
	t.speedFloat = 0
	snap := t.snapshotLocked()
	m.cond.Broadcast()
	m.mu.Unlock()
	m.publish(wshrpc.TransferEventData{Task: snap})
	m.persistTasks()
	return nil
}

func (m *Manager) Cancel(taskId string) error {
	m.mu.Lock()
	t := m.tasks[taskId]
	if t == nil {
		m.mu.Unlock()
		return errors.New("transfer not found")
	}
	if t.State == StateDone || t.State == StateFailed || t.State == StateCanceled {
		m.mu.Unlock()
		return nil
	}
	wasWaiting := t.State == StateWaiting
	t.State = StateCanceled
	t.Speed = 0
	t.Eta = 0
	t.UpdatedAt = time.Now().UnixMilli()
	cancel := t.cancel
	if wasWaiting {
		m.removeFromQueueLocked(taskId)
	}
	if m.reserved[t.DestPath] == taskId {
		delete(m.reserved, t.DestPath)
	}
	if m.uploadReserved[t.DestPath] == taskId {
		delete(m.uploadReserved, t.DestPath)
	}
	snap := t.snapshotLocked()
	m.cond.Broadcast()
	m.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	m.publish(wshrpc.TransferEventData{Task: snap})
	m.persistTasks()
	return nil
}

func (m *Manager) Retry(taskId string) error {
	m.mu.Lock()
	t := m.tasks[taskId]
	if t == nil {
		m.mu.Unlock()
		return errors.New("transfer not found")
	}
	if t.State != StateFailed {
		m.mu.Unlock()
		return errors.New("only failed transfers can be retried")
	}
	t.State = StateWaiting
	t.Loaded = 0
	t.FilesDone = 0
	if t.ItemKind == ItemKindDir {
		t.Total = 0
		t.FilesTotal = 0
	}
	t.Speed = 0
	t.Eta = 0
	t.Error = ""
	t.remoteTemp = ""
	t.partPath = ""
	t.UpdatedAt = time.Now().UnixMilli()
	t.lastSpeedTime = 0
	t.lastSpeedLoaded = 0
	t.speedFloat = 0
	t.lastPublish = 0
	t.cancel = nil
	t.ctx = nil
	m.queue = append(m.queue, t.Id)
	if t.Kind == KindUpload {
		m.uploadReserved[t.DestPath] = t.Id
	} else {
		m.reserved[t.DestPath] = t.Id
	}
	snap := t.snapshotLocked()
	m.mu.Unlock()
	m.cond.Broadcast()
	m.publish(wshrpc.TransferEventData{Task: snap})
	m.persistTasks()
	return nil
}

func (m *Manager) Remove(taskId string) error {
	m.mu.Lock()
	t := m.tasks[taskId]
	if t == nil {
		m.mu.Unlock()
		return errors.New("transfer not found")
	}
	if t.State == StateWaiting || t.State == StateRunning || t.State == StatePaused {
		m.mu.Unlock()
		return errors.New("cannot remove an active transfer")
	}
	delete(m.tasks, taskId)
	m.removeFromQueueLocked(taskId)
	if m.reserved[t.DestPath] == taskId {
		delete(m.reserved, t.DestPath)
	}
	if m.uploadReserved[t.DestPath] == taskId {
		delete(m.uploadReserved, t.DestPath)
	}
	m.mu.Unlock()
	m.publish(wshrpc.TransferEventData{RemovedTaskId: taskId})
	m.persistTasks()
	return nil
}

func (m *Manager) Clear(all bool) {
	m.mu.Lock()
	var removed []string
	var canceled []func()
	for id, t := range m.tasks {
		active := t.State == StateWaiting || t.State == StateRunning || t.State == StatePaused
		if !all && active {
			continue
		}
		if active {
			t.State = StateCanceled
			t.Speed = 0
			t.Eta = 0
			t.UpdatedAt = time.Now().UnixMilli()
			if t.cancel != nil {
				cancelFn := t.cancel
				canceled = append(canceled, cancelFn)
			}
		}
		removed = append(removed, id)
		m.removeFromQueueLocked(id)
		delete(m.tasks, id)
		if m.reserved[t.DestPath] == id {
			delete(m.reserved, t.DestPath)
		}
		if m.uploadReserved[t.DestPath] == id {
			delete(m.uploadReserved, t.DestPath)
		}
	}
	m.cond.Broadcast()
	m.mu.Unlock()
	for _, cancelFn := range canceled {
		cancelFn()
	}
	for _, id := range removed {
		m.publish(wshrpc.TransferEventData{RemovedTaskId: id})
	}
	m.persistTasks()
}

func (m *Manager) removeFromQueueLocked(taskId string) {
	if len(m.queue) == 0 {
		return
	}
	out := m.queue[:0]
	for _, id := range m.queue {
		if id != taskId {
			out = append(out, id)
		}
	}
	m.queue = out
}
