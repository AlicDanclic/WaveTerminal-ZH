// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0
// Modified by AlicDanclic for WaveTerminal-ZH (2026-12-24).

package blockcontroller

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/blocklogger"
	"github.com/wavetermdev/waveterm/pkg/filestore"
	"github.com/wavetermdev/waveterm/pkg/jobcontroller"
	"github.com/wavetermdev/waveterm/pkg/remote"
	"github.com/wavetermdev/waveterm/pkg/remote/conncontroller"
	"github.com/wavetermdev/waveterm/pkg/util/ds"
	"github.com/wavetermdev/waveterm/pkg/util/shellutil"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshrpc/wshclient"
	"github.com/wavetermdev/waveterm/pkg/wslconn"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

const (
	BlockController_Shell   = "shell"
	BlockController_Cmd     = "cmd"
	BlockController_Tsunami = "tsunami"
)

const (
	Status_Running = "running"
	Status_Done    = "done"
	Status_Init    = "init"
)

const (
	DefaultTermMaxFileSize = 2 * 1024 * 1024
	DefaultHtmlMaxFileSize = 256 * 1024
	MaxInitScriptSize      = 50 * 1024
)

const DefaultTimeout = 2 * time.Second
const DefaultGracefulKillWait = 400 * time.Millisecond

type BlockInputUnion struct {
	InputData []byte            `json:"inputdata,omitempty"`
	SigName   string            `json:"signame,omitempty"`
	TermSize  *waveobj.TermSize `json:"termsize,omitempty"`
}

type BlockControllerRuntimeStatus struct {
	BlockId           string `json:"blockid"`
	Version           int64  `json:"version"`
	ShellProcStatus   string `json:"shellprocstatus,omitempty"`
	ShellProcConnName string `json:"shellprocconnname,omitempty"`
	ShellProcExitCode int    `json:"shellprocexitcode"`
	TsunamiPort       int    `json:"tsunamiport,omitempty"`
	SessionId         string `json:"sessionid,omitempty"` // "main" 为主会话，其余为块内附加会话
}

// Controller interface that all block controllers must implement
type Controller interface {
	Start(ctx context.Context, blockMeta waveobj.MetaMapType, rtOpts *waveobj.RuntimeOpts, force bool) error
	Stop(graceful bool, newStatus string, destroy bool)
	GetRuntimeStatus() *BlockControllerRuntimeStatus // does not return nil
	GetConnName() string
	SendInput(input *BlockInputUnion) error
}

// 块内多会话支持
// ---------------------------------------------------------------------------
// 传统上 1 个块 = 1 个控制器 = 1 个 shell。为了支持「一个终端块内开多个终端」，
// 引入会话层：
//   - 主会话 sessionId = "main"，注册表键仍为 blockId（完全向后兼容）
//   - 附加会话注册表键为 blockId + "|" + sessionId
//   - 每个会话有独立的 terminal 输出文件 term（主）/ term:<sid>（附加）
const (
	SessionId_Main = "main"
)

func NormalizeSessionId(sessionId string) string {
	if sessionId == "" {
		return SessionId_Main
	}
	return sessionId
}

// ControllerSessionKey 返回注册表键；主会话保持 key == blockId
func ControllerSessionKey(blockId string, sessionId string) string {
	sid := NormalizeSessionId(sessionId)
	if sid == SessionId_Main {
		return blockId
	}
	return blockId + "|" + sid
}

// TermFileNameForSession 返回会话对应的终端输出文件名
func TermFileNameForSession(sessionId string) string {
	sid := NormalizeSessionId(sessionId)
	if sid == SessionId_Main {
		return wavebase.BlockFile_Term
	}
	return wavebase.BlockFile_Term + ":" + sid
}

// TermCacheFileNameForSession 返回会话回滚缓存文件名
// 主会话保持旧名字（cache:term:full），附加会话按 <sid> 分开存。
// 附加会话必须有自己的序列化快照：term:<sid> 是 2MB 环形原始字节文件，
// 一旦绕满就只能从半截流开始回放，全屏 TUI（alt-screen）会因此无法重建。
func TermCacheFileNameForSession(sessionId string) string {
	sid := NormalizeSessionId(sessionId)
	if sid == SessionId_Main {
		return wavebase.BlockFile_Cache
	}
	return wavebase.BlockFile_Cache + ":" + sid
}

// Registry for all controllers
var (
	controllerRegistry  = make(map[string]Controller)
	registryLock        sync.RWMutex
	blockResyncMutexMap = ds.MakeSyncMap[*sync.Mutex]()
)

func getBlockResyncMutex(blockId string) *sync.Mutex {
	return blockResyncMutexMap.GetOrCreate(blockId, func() *sync.Mutex {
		return &sync.Mutex{}
	})
}

// Registry operations
func getController(blockId string) Controller {
	return getControllerBySession(blockId, SessionId_Main)
}

func getControllerBySession(blockId string, sessionId string) Controller {
	registryLock.RLock()
	defer registryLock.RUnlock()
	return controllerRegistry[ControllerSessionKey(blockId, sessionId)]
}

// listControllersForBlock 列出某个块的全部会话（含主会话）
func listControllersForBlock(blockId string) map[string]Controller {
	registryLock.RLock()
	defer registryLock.RUnlock()
	result := make(map[string]Controller)
	for k, v := range controllerRegistry {
		if k == blockId || strings.HasPrefix(k, blockId+"|") {
			result[k] = v
		}
	}
	return result
}

func registerController(blockId string, controller Controller) {
	registerControllerForSession(blockId, SessionId_Main, controller)
}

func registerControllerForSession(blockId string, sessionId string, controller Controller) {
	var existingController Controller
	key := ControllerSessionKey(blockId, sessionId)

	registryLock.Lock()
	existing, exists := controllerRegistry[key]
	if exists {
		existingController = existing
	}
	controllerRegistry[key] = controller
	registryLock.Unlock()

	if existingController != nil {
		existingController.Stop(false, Status_Done, true)
		if NormalizeSessionId(sessionId) == SessionId_Main {
			wstore.DeleteRTInfo(waveobj.MakeORef(waveobj.OType_Block, blockId))
		}
	}
}

func deleteController(blockId string) {
	deleteControllerForSession(blockId, SessionId_Main)
}

func deleteControllerForSession(blockId string, sessionId string) {
	registryLock.Lock()
	defer registryLock.Unlock()
	delete(controllerRegistry, ControllerSessionKey(blockId, sessionId))
}

func getAllControllers() map[string]Controller {
	registryLock.RLock()
	defer registryLock.RUnlock()
	// Return a copy to avoid lock issues
	result := make(map[string]Controller)
	for k, v := range controllerRegistry {
		result[k] = v
	}
	return result
}

func InitBlockController() {
	rpcClient := wshclient.GetBareRpcClient()
	rpcClient.EventListener.On(wps.Event_BlockClose, handleBlockCloseEvent)
	wshclient.EventSubCommand(rpcClient, wps.SubscriptionRequest{
		Event:     wps.Event_BlockClose,
		AllScopes: true,
	}, nil)
}

func handleBlockCloseEvent(event *wps.WaveEvent) {
	blockId, ok := event.Data.(string)
	if !ok {
		log.Printf("[blockclose] invalid event data type")
		return
	}
	go DestroyBlockController(blockId)
}

// Public API Functions

func ResyncController(ctx context.Context, tabId string, blockId string, sessionId string, rtOpts *waveobj.RuntimeOpts, force bool) error {
	sid := NormalizeSessionId(sessionId)
	if tabId == "" || blockId == "" {
		return fmt.Errorf("invalid tabId or blockId passed to ResyncController")
	}

	mu := getBlockResyncMutex(ControllerSessionKey(blockId, sid))
	mu.Lock()
	defer mu.Unlock()

	blockData, err := wstore.DBMustGet[*waveobj.Block](ctx, blockId)
	if err != nil {
		return fmt.Errorf("error getting block: %w", err)
	}

	controllerName := blockData.Meta.GetString(waveobj.MetaKey_Controller, "")
	connName := blockData.Meta.GetString(waveobj.MetaKey_Connection, "")

	// Get existing controller（按会话）
	existing := getControllerBySession(blockId, sid)

	// Check for connection change FIRST - always destroy on conn change
	if existing != nil {
		existingConnName := existing.GetConnName()
		if existingConnName != connName {
			log.Printf("stopping blockcontroller %s due to conn change (from %q to %q)\n", blockId, existingConnName, connName)
			destroyControllerForSession(blockId, sid)
			time.Sleep(100 * time.Millisecond)
			existing = nil
		}
	}

	// If no controller needed, stop existing if present
	if controllerName == "" {
		if existing != nil {
			destroyControllerForSession(blockId, sid)
		}
		return nil
	}

	// Determine if we should use DurableShellController vs ShellController
	shouldUseDurableShellController := sid == SessionId_Main && controllerName == BlockController_Shell && jobcontroller.IsBlockIdTermDurable(blockId)

	// Check if we need to morph controller type
	if existing != nil {
		needsReplace := false

		switch existing.(type) {
		case *ShellController:
			if controllerName != BlockController_Shell && controllerName != BlockController_Cmd {
				needsReplace = true
			} else if shouldUseDurableShellController {
				needsReplace = true
			}
		case *DurableShellController:
			if !shouldUseDurableShellController {
				needsReplace = true
			}
		case *TsunamiController:
			if controllerName != BlockController_Tsunami {
				needsReplace = true
			}
		}

		if needsReplace {
			log.Printf("stopping blockcontroller %s due to controller type change\n", blockId)
			destroyControllerForSession(blockId, sid)
			time.Sleep(100 * time.Millisecond)
			existing = nil
		}
	}

	// Force restart if requested
	if force && existing != nil {
		destroyControllerForSession(blockId, sid)
		time.Sleep(100 * time.Millisecond)
		existing = nil
	}

	// Destroy done controllers before restarting
	if existing != nil {
		status := existing.GetRuntimeStatus()
		if status.ShellProcStatus == Status_Done {
			log.Printf("destroying blockcontroller %s with done status before restart\n", blockId)
			destroyControllerForSession(blockId, sid)
			time.Sleep(100 * time.Millisecond)
			existing = nil
		}
	}

	// Create or restart controller
	var controller Controller
	if existing != nil {
		controller = existing
	} else if sid != SessionId_Main {
		// 附加会话：只支持 shell/cmd
		switch controllerName {
		case BlockController_Shell, BlockController_Cmd:
			controller = MakeShellControllerForSession(tabId, blockId, controllerName, connName, sid)
			registerControllerForSession(blockId, sid, controller)
		default:
			return fmt.Errorf("multi-session is not supported for controller type %q", controllerName)
		}
	} else {
		// Create new controller based on type
		switch controllerName {
		case BlockController_Shell, BlockController_Cmd:
			if shouldUseDurableShellController {
				controller = MakeDurableShellController(tabId, blockId, controllerName, connName)
			} else {
				controller = MakeShellController(tabId, blockId, controllerName, connName)
			}
			registerController(blockId, controller)

		case BlockController_Tsunami:
			controller = MakeTsunamiController(tabId, blockId, connName)
			registerController(blockId, controller)

		default:
			return fmt.Errorf("unknown controller type %q", controllerName)
		}
	}

	// Check if we need to start/restart
	status := controller.GetRuntimeStatus()
	if status.ShellProcStatus == Status_Init {
		// For shell/cmd, check connection status first (for non-local connections)
		if controllerName == BlockController_Shell || controllerName == BlockController_Cmd {
			if !conncontroller.IsLocalConnName(connName) {
				err = CheckConnStatus(blockId)
				if err != nil {
					return fmt.Errorf("cannot start shellproc: %w", err)
				}
			}
		}

		// Start controller
		err = controller.Start(ctx, blockData.Meta, rtOpts, force)
		if err != nil {
			return fmt.Errorf("error starting controller: %w", err)
		}
	}

	return nil
}

func GetBlockControllerRuntimeStatus(blockId string) *BlockControllerRuntimeStatus {
	return GetBlockControllerSessionStatus(blockId, SessionId_Main)
}

func GetBlockControllerSessionStatus(blockId string, sessionId string) *BlockControllerRuntimeStatus {
	controller := getControllerBySession(blockId, sessionId)
	if controller == nil {
		return nil
	}
	return controller.GetRuntimeStatus()
}

// DestroyBlockController 销毁该块的全部会话（主会话 + 附加会话）
func DestroyBlockController(blockId string) {
	controllers := listControllersForBlock(blockId)
	if len(controllers) == 0 {
		return
	}
	if mainController, ok := controllers[blockId]; ok {
		mainController.Stop(true, Status_Done, true)
		wstore.DeleteRTInfo(waveobj.MakeORef(waveobj.OType_Block, blockId))
		deleteController(blockId)
	}
	for key, controller := range controllers {
		if key == blockId {
			continue
		}
		controller.Stop(true, Status_Done, true)
		registryLock.Lock()
		delete(controllerRegistry, key)
		registryLock.Unlock()
	}
}

// destroyControllerForSession 销毁单个会话（主会话会连带清理其附加会话）
func destroyControllerForSession(blockId string, sessionId string) {
	sid := NormalizeSessionId(sessionId)
	if sid == SessionId_Main {
		DestroyBlockController(blockId)
		return
	}
	controller := getControllerBySession(blockId, sid)
	if controller == nil {
		// 仍要确保注册表干净
		deleteControllerForSession(blockId, sid)
		return
	}
	controller.Stop(true, Status_Done, true)
	deleteControllerForSession(blockId, sid)
}

func sendConnMonitorInputNotification(controller Controller) {
	connName := controller.GetConnName()
	if connName == "" || conncontroller.IsLocalConnName(connName) || conncontroller.IsWslConnName(connName) {
		return
	}

	connOpts, parseErr := remote.ParseOpts(connName)
	if parseErr != nil {
		return
	}
	sshConn := conncontroller.MaybeGetConn(connOpts)
	if sshConn != nil {
		monitor := sshConn.GetMonitor()
		if monitor != nil {
			monitor.NotifyInput()
		}
	}
}

func SendInput(blockId string, inputUnion *BlockInputUnion) error {
	return SendInputToSession(blockId, SessionId_Main, inputUnion)
}

func SendInputToSession(blockId string, sessionId string, inputUnion *BlockInputUnion) error {
	controller := getControllerBySession(blockId, sessionId)
	if controller == nil {
		sid := NormalizeSessionId(sessionId)
		if sid == SessionId_Main {
			return fmt.Errorf("no controller found for block %s", blockId)
		}
		return fmt.Errorf("no controller found for block %s session %s", blockId, sid)
	}
	sendConnMonitorInputNotification(controller)
	return controller.SendInput(inputUnion)
}

// DestroySessionController 只销毁某个会话的控制器（保留其回滚文件，用于重启）
func DestroySessionController(blockId string, sessionId string) {
	destroyControllerForSession(blockId, sessionId)
}

// CreateSession 为块创建并启动一个附加会话（块内多终端）
func CreateSession(ctx context.Context, tabId string, blockId string, sessionId string, rtOpts *waveobj.RuntimeOpts) (string, error) {
	sid := NormalizeSessionId(sessionId)
	if sid == SessionId_Main {
		return "", fmt.Errorf("cannot create the main session")
	}
	if getControllerBySession(blockId, sid) != nil {
		return "", fmt.Errorf("session %q already exists for block %s", sid, blockId)
	}
	blockData, err := wstore.DBMustGet[*waveobj.Block](ctx, blockId)
	if err != nil {
		return "", fmt.Errorf("error getting block: %w", err)
	}
	controllerName := blockData.Meta.GetString(waveobj.MetaKey_Controller, "")
	if controllerName != BlockController_Shell && controllerName != BlockController_Cmd {
		return "", fmt.Errorf("multi-session is only supported for shell/cmd blocks (got %q)", controllerName)
	}
	if jobcontroller.IsBlockIdTermDurable(blockId) {
		// durable 只作用于主会话（见 blockcontroller.go 里 shouldUseDurableShellController 的 sid==main 判断）；
		// 附加会话是独立普通 ShellController，写自己的 term:<sid>，与 durable 主会话互不冲突。
		// 这里只记日志、不再拒绝：否则 SSH（默认 durable）/带 JobId 的块上“＋新会话”永远不可用。
		log.Printf("block %s is durable; additional session %s will not be durable\n", blockId, sid)
	}
	connName := blockData.Meta.GetString(waveobj.MetaKey_Connection, "")
	controller := MakeShellControllerForSession(tabId, blockId, controllerName, connName, sid)
	registerControllerForSession(blockId, sid, controller)
	if !conncontroller.IsLocalConnName(connName) {
		if err := CheckConnStatus(blockId); err != nil {
			destroyControllerForSession(blockId, sid)
			return "", fmt.Errorf("cannot start session: %w", err)
		}
	}
	if err := controller.Start(ctx, blockData.Meta, rtOpts, false); err != nil {
		destroyControllerForSession(blockId, sid)
		return "", fmt.Errorf("error starting session: %w", err)
	}
	log.Printf("created block session blockid=%s sessionid=%s\n", blockId, sid)
	return sid, nil
}

// CloseSession 关闭并清理一个附加会话（连同其输出文件）
func CloseSession(ctx context.Context, blockId string, sessionId string) error {
	sid := NormalizeSessionId(sessionId)
	if sid == SessionId_Main {
		return fmt.Errorf("cannot close the main session")
	}
	destroyControllerForSession(blockId, sid)
	ctx, cancelFn := context.WithTimeout(context.Background(), DefaultTimeout)
	defer cancelFn()
	fileName := TermFileNameForSession(sid)
	if err := filestore.WFS.DeleteFile(ctx, blockId, fileName); err != nil && !errors.Is(err, fs.ErrNotExist) {
		log.Printf("error deleting session term file (blockid=%s sessionid=%s): %v\n", blockId, sid, err)
	}
	log.Printf("closed block session blockid=%s sessionid=%s\n", blockId, sid)
	return nil
}

// only call this on shutdown
func StopAllBlockControllersForShutdown() {
	controllers := getAllControllers()
	for blockId, controller := range controllers {
		status := controller.GetRuntimeStatus()
		if status != nil && status.ShellProcStatus == Status_Running {
			go func(id string, c Controller) {
				c.Stop(true, Status_Done, false)
				wstore.DeleteRTInfo(waveobj.MakeORef(waveobj.OType_Block, id))
			}(blockId, controller)
		}
	}
}

func getBoolFromMeta(meta map[string]any, key string, def bool) bool {
	ival, found := meta[key]
	if !found || ival == nil {
		return def
	}
	if val, ok := ival.(bool); ok {
		return val
	}
	return def
}

func getTermSize(bdata *waveobj.Block) waveobj.TermSize {
	if bdata.RuntimeOpts != nil {
		return bdata.RuntimeOpts.TermSize
	} else {
		return waveobj.TermSize{
			Rows: 25,
			Cols: 80,
		}
	}
}

func HandleAppendBlockFile(blockId string, blockFile string, data []byte) error {
	ctx, cancelFn := context.WithTimeout(context.Background(), DefaultTimeout)
	defer cancelFn()
	err := filestore.WFS.AppendData(ctx, blockId, blockFile, data)
	if err != nil {
		return fmt.Errorf("error appending to blockfile: %w", err)
	}
	wps.Broker.Publish(wps.WaveEvent{
		Event: wps.Event_BlockFile,
		Scopes: []string{
			waveobj.MakeORef(waveobj.OType_Block, blockId).String(),
		},
		Data: &wps.WSFileEventData{
			ZoneId:   blockId,
			FileName: blockFile,
			FileOp:   wps.FileOp_Append,
			Data64:   base64.StdEncoding.EncodeToString(data),
		},
	})
	return nil
}

func HandleTruncateBlockFile(blockId string, sessionId string) error {
	fileName := TermFileNameForSession(sessionId)
	ctx, cancelFn := context.WithTimeout(context.Background(), DefaultTimeout)
	defer cancelFn()
	err := filestore.WFS.WriteFile(ctx, blockId, fileName, nil)
	if err == fs.ErrNotExist {
		return nil
	}
	if err != nil {
		return fmt.Errorf("error truncating blockfile: %w", err)
	}
	cacheFile := TermCacheFileNameForSession(sessionId)
	if cacheFile != "" {
		err = filestore.WFS.DeleteFile(ctx, blockId, cacheFile)
		if err == fs.ErrNotExist {
			err = nil
		}
		if err != nil {
			log.Printf("error deleting cache file (continuing): %v\n", err)
		}
	}
	wps.Broker.Publish(wps.WaveEvent{
		Event:  wps.Event_BlockFile,
		Scopes: []string{waveobj.MakeORef(waveobj.OType_Block, blockId).String()},
		Data: &wps.WSFileEventData{
			ZoneId:   blockId,
			FileName: fileName,
			FileOp:   wps.FileOp_Truncate,
		},
	})
	return nil

}

func debugLog(ctx context.Context, fmtStr string, args ...interface{}) {
	blocklogger.Infof(ctx, "[conndebug] "+fmtStr, args...)
	log.Printf(fmtStr, args...)
}

func CheckConnStatus(blockId string) error {
	bdata, err := wstore.DBMustGet[*waveobj.Block](context.Background(), blockId)
	if err != nil {
		return fmt.Errorf("error getting block: %w", err)
	}
	connName := bdata.Meta.GetString(waveobj.MetaKey_Connection, "")
	if conncontroller.IsLocalConnName(connName) {
		return nil
	}
	if strings.HasPrefix(connName, "wsl://") {
		distroName := strings.TrimPrefix(connName, "wsl://")
		conn := wslconn.GetWslConn(distroName)
		connStatus := conn.DeriveConnStatus()
		if connStatus.Status != conncontroller.Status_Connected {
			return fmt.Errorf("not connected: %s", connStatus.Status)
		}
		return nil
	}
	opts, err := remote.ParseOpts(connName)
	if err != nil {
		return fmt.Errorf("error parsing connection name: %w", err)
	}
	conn := conncontroller.MaybeGetConn(opts)
	if conn == nil {
		return fmt.Errorf("no connection found")
	}
	connStatus := conn.DeriveConnStatus()
	if connStatus.Status != conncontroller.Status_Connected {
		return fmt.Errorf("not connected: %s", connStatus.Status)
	}
	return nil
}

func makeSwapToken(ctx context.Context, logCtx context.Context, blockId string, blockMeta waveobj.MetaMapType, remoteName string, shellType string) *shellutil.TokenSwapEntry {
	token := &shellutil.TokenSwapEntry{
		Token: uuid.New().String(),
		Env:   make(map[string]string),
		Exp:   time.Now().Add(5 * time.Minute),
	}
	token.Env["TERM_PROGRAM"] = "waveterm"
	token.Env["WAVETERM_BLOCKID"] = blockId
	token.Env["WAVETERM_VERSION"] = wavebase.WaveVersion
	token.Env["WAVETERM"] = "1"
	tabId, err := wstore.DBFindTabForBlockId(ctx, blockId)
	if err != nil {
		log.Printf("error finding tab for block: %v\n", err)
	} else {
		token.Env["WAVETERM_TABID"] = tabId
	}
	if tabId != "" {
		wsId, err := wstore.DBFindWorkspaceForTabId(ctx, tabId)
		if err != nil {
			log.Printf("error finding workspace for tab: %v\n", err)
		} else {
			token.Env["WAVETERM_WORKSPACEID"] = wsId
		}
	}
	token.Env["WAVETERM_CLIENTID"] = wstore.GetClientId()
	token.Env["WAVETERM_CONN"] = remoteName
	envMap, err := resolveEnvMap(blockId, blockMeta, remoteName)
	if err != nil {
		log.Printf("error resolving env map: %v\n", err)
	}
	for k, v := range envMap {
		token.Env[k] = v
	}
	token.ScriptText = getCustomInitScript(logCtx, blockMeta, remoteName, shellType)
	return token
}
