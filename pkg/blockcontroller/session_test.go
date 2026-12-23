// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package blockcontroller

import (
	"context"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// fakeController 只用于测试注册表/会话生命周期，不涉及真实 PTY
type fakeController struct {
	blockId   string
	connName  string
	sessionId string
	status    string
	stopped   bool
}

func (f *fakeController) Start(ctx context.Context, blockMeta waveobj.MetaMapType, rtOpts *waveobj.RuntimeOpts, force bool) error {
	f.status = Status_Running
	return nil
}

func (f *fakeController) Stop(graceful bool, newStatus string, destroy bool) {
	f.stopped = true
	f.status = newStatus
}

func (f *fakeController) GetRuntimeStatus() *BlockControllerRuntimeStatus {
	rtn := &BlockControllerRuntimeStatus{BlockId: f.blockId, ShellProcStatus: f.status}
	if NormalizeSessionId(f.sessionId) != SessionId_Main {
		rtn.SessionId = f.sessionId
	}
	return rtn
}

func (f *fakeController) GetConnName() string { return f.connName }

func (f *fakeController) SendInput(input *BlockInputUnion) error { return nil }

func TestSessionFileNames(t *testing.T) {
	cases := []struct {
		sessionId string
		wantTerm  string
		wantCache string
		wantKey   string
	}{
		{"", "term", "cache:term:full", "b1"},
		{"main", "term", "cache:term:full", "b1"},
		{"s1", "term:s1", "cache:term:full:s1", "b1|s1"},
		{"abc-123", "term:abc-123", "cache:term:full:abc-123", "b1|abc-123"},
	}
	for _, tc := range cases {
		if got := TermFileNameForSession(tc.sessionId); got != tc.wantTerm {
			t.Fatalf("TermFileNameForSession(%q) = %q, want %q", tc.sessionId, got, tc.wantTerm)
		}
		if got := TermCacheFileNameForSession(tc.sessionId); got != tc.wantCache {
			t.Fatalf("TermCacheFileNameForSession(%q) = %q, want %q", tc.sessionId, got, tc.wantCache)
		}
		if got := ControllerSessionKey("b1", tc.sessionId); got != tc.wantKey {
			t.Fatalf("ControllerSessionKey(%q) = %q, want %q", tc.sessionId, got, tc.wantKey)
		}
	}
}

func TestSessionRegistry(t *testing.T) {
	const blockId = "test-block-sessions"

	main := &fakeController{blockId: blockId, connName: "", sessionId: SessionId_Main, status: Status_Running}
	registerController(blockId, main)

	s1 := &fakeController{blockId: blockId, connName: "", sessionId: "s1", status: Status_Running}
	registerControllerForSession(blockId, "s1", s1)

	if c := getController(blockId); c != main {
		t.Fatalf("getController should return the main session controller")
	}
	if c := getControllerBySession(blockId, "s1"); c != s1 {
		t.Fatalf("getControllerBySession should return the s1 controller")
	}
	if c := getControllerBySession(blockId, "missing"); c != nil {
		t.Fatalf("unknown session should return nil")
	}
	controllers := listControllersForBlock(blockId)
	if len(controllers) != 2 {
		t.Fatalf("listControllersForBlock = %d controllers, want 2", len(controllers))
	}

	// 主会话状态里不带 sessionid，附加会话带上
	if st := GetBlockControllerRuntimeStatus(blockId); st == nil || st.SessionId != "" {
		t.Fatalf("main status should not carry sessionid: %+v", st)
	}
	if st := GetBlockControllerSessionStatus(blockId, "s1"); st == nil || st.SessionId != "s1" {
		t.Fatalf("session status should carry sessionid: %+v", st)
	}

	// 关闭单个会话：只销毁它
	destroyControllerForSession(blockId, "s1")
	if !s1.stopped {
		t.Fatalf("session s1 should be stopped")
	}
	if getControllerBySession(blockId, "s1") != nil {
		t.Fatalf("session s1 should be removed from the registry")
	}
	if main.stopped {
		t.Fatalf("main session should still be running after closing s1")
	}

	// 销毁整个块：主会话 + 残留会话都清理
	s2 := &fakeController{blockId: blockId, connName: "", sessionId: "s2", status: Status_Running}
	registerControllerForSession(blockId, "s2", s2)
	DestroyBlockController(blockId)
	if !main.stopped || !s2.stopped {
		t.Fatalf("DestroyBlockController should stop all sessions (main=%v s2=%v)", main.stopped, s2.stopped)
	}
	if len(listControllersForBlock(blockId)) != 0 {
		t.Fatalf("registry should be empty after DestroyBlockController")
	}
}
