// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

package wshserver

import (
	"context"

	"github.com/wavetermdev/waveterm/pkg/transfers"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
)

func (ws *WshServer) TransferListCommand(ctx context.Context) ([]*wshrpc.TransferTaskStatus, error) {
	return transfers.GetManager().ListTasks(), nil
}

func (ws *WshServer) TransferStartDownloadCommand(ctx context.Context, data wshrpc.CommandTransferStartDownloadData) (*wshrpc.CommandTransferStartDownloadRtnData, error) {
	return transfers.GetManager().StartDownload(ctx, data)
}

func (ws *WshServer) TransferStartUploadCommand(ctx context.Context, data wshrpc.CommandTransferStartUploadData) (*wshrpc.CommandTransferStartUploadRtnData, error) {
	return transfers.GetManager().StartUpload(ctx, data)
}

func (ws *WshServer) TransferStartUploadDirCommand(ctx context.Context, data wshrpc.CommandTransferStartUploadDirData) (*wshrpc.CommandTransferStartUploadDirRtnData, error) {
	return transfers.GetManager().StartUploadDir(ctx, data)
}

func (ws *WshServer) TransferPauseCommand(ctx context.Context, taskId string) error {
	return transfers.GetManager().Pause(taskId)
}

func (ws *WshServer) TransferResumeCommand(ctx context.Context, taskId string) error {
	return transfers.GetManager().Resume(taskId)
}

func (ws *WshServer) TransferRetryCommand(ctx context.Context, taskId string) error {
	return transfers.GetManager().Retry(taskId)
}

func (ws *WshServer) TransferCancelCommand(ctx context.Context, taskId string) error {
	return transfers.GetManager().Cancel(taskId)
}

func (ws *WshServer) TransferRemoveCommand(ctx context.Context, taskId string) error {
	return transfers.GetManager().Remove(taskId)
}

func (ws *WshServer) TransferClearCommand(ctx context.Context, data wshrpc.CommandTransferClearData) error {
	transfers.GetManager().Clear(data.All)
	return nil
}
