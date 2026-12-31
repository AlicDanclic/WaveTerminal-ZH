// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

package wshrpc

import "context"

// WshRpcTransferInterface contains RPCs for the backend-managed transfer queue
// (Xterminal-style chunked downloads, pause/resume/retry, folder archives).
type WshRpcTransferInterface interface {
	TransferListCommand(ctx context.Context) ([]*TransferTaskStatus, error)
	TransferStartDownloadCommand(ctx context.Context, data CommandTransferStartDownloadData) (*CommandTransferStartDownloadRtnData, error)
	TransferStartUploadCommand(ctx context.Context, data CommandTransferStartUploadData) (*CommandTransferStartUploadRtnData, error)
	TransferStartUploadDirCommand(ctx context.Context, data CommandTransferStartUploadDirData) (*CommandTransferStartUploadDirRtnData, error)
	TransferPauseCommand(ctx context.Context, taskId string) error
	TransferResumeCommand(ctx context.Context, taskId string) error
	TransferRetryCommand(ctx context.Context, taskId string) error
	TransferCancelCommand(ctx context.Context, taskId string) error
	TransferRemoveCommand(ctx context.Context, taskId string) error
	TransferClearCommand(ctx context.Context, data CommandTransferClearData) error
}

type TransferTaskStatus struct {
	Id         string `json:"id"`
	Kind       string `json:"kind"`
	ItemKind   string `json:"itemkind,omitempty"`
	State      string `json:"state"`
	Name       string `json:"name"`
	SourceUri  string `json:"sourceuri,omitempty"`
	SourcePath string `json:"sourcepath,omitempty"`
	DestPath   string `json:"destpath,omitempty"`
	Conn       string `json:"conn,omitempty"`
	Total      int64  `json:"total,omitempty"`
	Loaded     int64  `json:"loaded,omitempty"`
	FilesTotal int    `json:"filestotal,omitempty"`
	FilesDone  int    `json:"filesdone,omitempty"`
	Speed      int64  `json:"speed,omitempty"`
	Eta        int64  `json:"eta,omitempty"`
	Error      string `json:"error,omitempty"`
	StartedAt  int64  `json:"startedat"`
	UpdatedAt  int64  `json:"updatedat"`
}

type TransferEventData struct {
	Task          *TransferTaskStatus `json:"task,omitempty"`
	RemovedTaskId string              `json:"removedtaskid,omitempty"`
}

type CommandTransferStartDownloadData struct {
	Uri              string `json:"uri"`
	Conn             string `json:"conn,omitempty"`
	Name             string `json:"name,omitempty"`
	IsDir            bool   `json:"isdir,omitempty"`
	DestPath         string `json:"destpath,omitempty"`
	ConflictOverride string `json:"conflictoverride,omitempty"`
}

type CommandTransferStartDownloadRtnData struct {
	Task          *TransferTaskStatus `json:"task,omitempty"`
	NeedDecision  string              `json:"needdecision,omitempty"` // savepath | conflict
	SuggestedPath string              `json:"suggestedpath,omitempty"`
	SuggestedName string              `json:"suggestedname,omitempty"`
	Skipped       bool                `json:"skipped,omitempty"`
}

type CommandTransferStartUploadData struct {
	Conn             string `json:"conn,omitempty"`
	DestDir          string `json:"destdir"`
	RelPath          string `json:"relpath"`
	LocalPath        string `json:"localpath"`
	ConflictOverride string `json:"conflictoverride,omitempty"`
}

type CommandTransferStartUploadRtnData struct {
	Task          *TransferTaskStatus `json:"task,omitempty"`
	NeedDecision  string              `json:"needdecision,omitempty"` // conflict
	SuggestedPath string              `json:"suggestedpath,omitempty"`
	SuggestedName string              `json:"suggestedname,omitempty"`
	Skipped       bool                `json:"skipped,omitempty"`
}

type CommandTransferStartUploadDirData struct {
	Conn             string `json:"conn,omitempty"`
	DestDir          string `json:"destdir"`
	RelPath          string `json:"relpath"`
	LocalDir         string `json:"localdir"`
	ConflictOverride string `json:"conflictoverride,omitempty"`
}

type CommandTransferStartUploadDirRtnData struct {
	Task          *TransferTaskStatus `json:"task,omitempty"`
	NeedDecision  string              `json:"needdecision,omitempty"` // conflict
	SuggestedPath string              `json:"suggestedpath,omitempty"`
	SuggestedName string              `json:"suggestedname,omitempty"`
	Skipped       bool                `json:"skipped,omitempty"`
}

type CommandTransferClearData struct {
	All bool `json:"all,omitempty"`
}
