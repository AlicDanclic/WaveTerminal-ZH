// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0
// Modified by AlicDanclic for WaveTerminal-ZH (2026-12-30).

package wshfs

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"log"
	"os"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/remote/connparse"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshrpc/wshclient"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

const (
	RemoteFileTransferSizeLimit = 32 * 1024 * 1024
	DefaultTimeout              = 30 * time.Second
	FileMode                    = os.FileMode(0644)
	DirMode                     = os.FileMode(0755) | os.ModeDir
	RecursiveRequiredError      = "recursive flag must be set for directory operations"
	MergeRequiredError          = "directory already exists at %q, set overwrite flag to delete the existing contents or set merge flag to merge the contents"
	OverwriteRequiredError      = "file already exists at %q, set overwrite flag to delete the existing file"
)

// This needs to be set by whoever initializes the client, either main-server or wshcmd-connserver
var RpcClient *wshutil.WshRpc
var RpcClientRouteId string

func parseConnection(ctx context.Context, path string) (*connparse.Connection, error) {
	conn, err := connparse.ParseURIAndReplaceCurrentHost(ctx, path)
	if err != nil {
		return nil, fmt.Errorf("error parsing connection %s: %w", path, err)
	}
	return conn, nil
}

func Read(ctx context.Context, data wshrpc.FileData) (*wshrpc.FileData, error) {
	if data.Info == nil {
		return nil, fmt.Errorf("file info is required")
	}
	log.Printf("Read: %v", data.Info.Path)
	conn, err := parseConnection(ctx, data.Info.Path)
	if err != nil {
		return nil, err
	}
	broker := RpcClient.StreamBroker
	if broker == nil {
		return nil, fmt.Errorf("stream broker not available")
	}
	if RpcClientRouteId == "" {
		return nil, fmt.Errorf("no route id available")
	}
	readerRouteId := RpcClientRouteId
	writerRouteId := wshutil.MakeConnectionRouteId(conn.Host)
	reader, streamMeta := broker.CreateStreamReader(readerRouteId, writerRouteId, 256*1024)
	defer reader.Close()
	go func() {
		<-ctx.Done()
		reader.Close()
	}()
	byteRange := ""
	if data.At != nil && data.At.Size > 0 {
		byteRange = fmt.Sprintf("%d-%d", data.At.Offset, data.At.Offset+int64(data.At.Size)-1)
	}
	remoteData := wshrpc.CommandRemoteFileStreamData{
		Path:       conn.Path,
		ByteRange:  byteRange,
		StreamMeta: *streamMeta,
	}
	fileInfo, err := wshclient.RemoteFileStreamCommand(RpcClient, remoteData, &wshrpc.RpcOpts{Route: writerRouteId})
	if err != nil {
		return nil, fmt.Errorf("starting remote file stream: %w", err)
	}
	var rawData []byte
	if fileInfo != nil && !fileInfo.IsDir {
		rawData, err = io.ReadAll(reader)
		if err != nil {
			return nil, fmt.Errorf("reading file stream: %w", err)
		}
	}
	rtnData := &wshrpc.FileData{Info: fileInfo}
	if len(rawData) > 0 {
		rtnData.Data64 = base64.StdEncoding.EncodeToString(rawData)
	}
	return rtnData, nil
}

func GetConnectionRouteId(ctx context.Context, path string) (string, error) {
	conn, err := parseConnection(ctx, path)
	if err != nil {
		return "", err
	}
	return wshutil.MakeConnectionRouteId(conn.Host), nil
}

func FileStream(ctx context.Context, data wshrpc.CommandFileStreamData) (*wshrpc.FileInfo, error) {
	if data.Info == nil {
		return nil, fmt.Errorf("file info is required")
	}
	log.Printf("FileStream: %v", data.Info.Path)
	conn, err := parseConnection(ctx, data.Info.Path)
	if err != nil {
		return nil, err
	}
	remoteData := wshrpc.CommandRemoteFileStreamData{
		Path:       conn.Path,
		ByteRange:  data.ByteRange,
		StreamMeta: data.StreamMeta,
	}
	return wshclient.RemoteFileStreamCommand(RpcClient, remoteData, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
}

func ListEntries(ctx context.Context, path string, opts *wshrpc.FileListOpts) ([]*wshrpc.FileInfo, error) {
	log.Printf("ListEntries: %v", path)
	conn, err := parseConnection(ctx, path)
	if err != nil {
		return nil, err
	}
	var entries []*wshrpc.FileInfo
	rtnCh := listEntriesStream(conn, opts)
	for respUnion := range rtnCh {
		if respUnion.Error != nil {
			return nil, respUnion.Error
		}
		resp := respUnion.Response
		entries = append(entries, resp.FileInfo...)
	}
	return entries, nil
}

func ListEntriesStream(ctx context.Context, path string, opts *wshrpc.FileListOpts) <-chan wshrpc.RespOrErrorUnion[wshrpc.CommandRemoteListEntriesRtnData] {
	log.Printf("ListEntriesStream: %v", path)
	conn, err := parseConnection(ctx, path)
	if err != nil {
		return wshutil.SendErrCh[wshrpc.CommandRemoteListEntriesRtnData](err)
	}
	return listEntriesStream(conn, opts)
}

func listEntriesStream(conn *connparse.Connection, opts *wshrpc.FileListOpts) <-chan wshrpc.RespOrErrorUnion[wshrpc.CommandRemoteListEntriesRtnData] {
	return wshclient.RemoteListEntriesCommand(RpcClient, wshrpc.CommandRemoteListEntriesData{Path: conn.Path, Opts: opts}, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
}

func Stat(ctx context.Context, path string) (*wshrpc.FileInfo, error) {
	log.Printf("Stat: %v", path)
	conn, err := parseConnection(ctx, path)
	if err != nil {
		return nil, err
	}
	return stat(conn)
}

func stat(conn *connparse.Connection) (*wshrpc.FileInfo, error) {
	return wshclient.RemoteFileInfoCommand(RpcClient, conn.Path, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
}

func PutFile(ctx context.Context, data wshrpc.FileData) error {
	log.Printf("PutFile: %v", data.Info.Path)
	conn, err := parseConnection(ctx, data.Info.Path)
	if err != nil {
		return err
	}
	dataSize := base64.StdEncoding.DecodedLen(len(data.Data64))
	if dataSize > RemoteFileTransferSizeLimit {
		return fmt.Errorf("file data size %d exceeds transfer limit of %d bytes", dataSize, RemoteFileTransferSizeLimit)
	}
	info := data.Info
	if info == nil {
		info = &wshrpc.FileInfo{Opts: &wshrpc.FileOpts{}}
	} else if info.Opts == nil {
		info.Opts = &wshrpc.FileOpts{}
	}
	info.Path = conn.Path
	info.Opts.Truncate = true
	data.Info = info
	return wshclient.RemoteWriteFileCommand(RpcClient, data, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
}

func Append(ctx context.Context, data wshrpc.FileData) error {
	log.Printf("Append: %v", data.Info.Path)
	conn, err := parseConnection(ctx, data.Info.Path)
	if err != nil {
		return err
	}
	dataSize := base64.StdEncoding.DecodedLen(len(data.Data64))
	if dataSize > RemoteFileTransferSizeLimit {
		return fmt.Errorf("file data size %d exceeds transfer limit of %d bytes", dataSize, RemoteFileTransferSizeLimit)
	}
	info := data.Info
	if info == nil {
		info = &wshrpc.FileInfo{Path: conn.Path, Opts: &wshrpc.FileOpts{}}
	} else if info.Opts == nil {
		info.Opts = &wshrpc.FileOpts{}
	}
	info.Path = conn.Path
	info.Opts.Append = true
	data.Info = info
	return wshclient.RemoteWriteFileCommand(RpcClient, data, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
}

func Mkdir(ctx context.Context, path string) error {
	log.Printf("Mkdir: %v", path)
	conn, err := parseConnection(ctx, path)
	if err != nil {
		return err
	}
	return wshclient.RemoteMkdirCommand(RpcClient, conn.Path, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
}

func Move(ctx context.Context, data wshrpc.CommandFileCopyData) error {
	opts := data.Opts
	if opts == nil {
		opts = &wshrpc.FileCopyOpts{}
	}
	log.Printf("Move: srcuri: %v, desturi: %v, opts: %v", data.SrcUri, data.DestUri, opts)
	srcConn, err := parseConnection(ctx, data.SrcUri)
	if err != nil {
		return fmt.Errorf("error parsing source connection: %w", err)
	}
	destConn, err := parseConnection(ctx, data.DestUri)
	if err != nil {
		return fmt.Errorf("error parsing destination connection: %w", err)
	}
	if srcConn.Host != destConn.Host {
		isDir, err := copyInternal(srcConn, destConn, opts)
		if err != nil {
			return fmt.Errorf("cannot copy %q to %q: %w", data.SrcUri, data.DestUri, err)
		}
		return delete_(srcConn, opts.Recursive && isDir)
	}
	return moveInternal(srcConn, destConn, opts)
}

func Copy(ctx context.Context, data wshrpc.CommandFileCopyData) error {
	opts := data.Opts
	if opts == nil {
		opts = &wshrpc.FileCopyOpts{}
	}
	log.Printf("Copy: srcuri: %v, desturi: %v, opts: %v", data.SrcUri, data.DestUri, opts)
	srcConn, err := parseConnection(ctx, data.SrcUri)
	if err != nil {
		return fmt.Errorf("error parsing source connection: %w", err)
	}
	destConn, err := parseConnection(ctx, data.DestUri)
	if err != nil {
		return fmt.Errorf("error parsing destination connection: %w", err)
	}
	_, err = copyInternal(srcConn, destConn, opts)
	return err
}

func Delete(ctx context.Context, data wshrpc.CommandDeleteFileData) error {
	log.Printf("Delete: %v", data)
	conn, err := parseConnection(ctx, data.Path)
	if err != nil {
		return err
	}
	return delete_(conn, data.Recursive)
}

func delete_(conn *connparse.Connection, recursive bool) error {
	return wshclient.RemoteFileDeleteCommand(RpcClient, wshrpc.CommandDeleteFileData{Path: conn.Path, Recursive: recursive}, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
}

func Join(ctx context.Context, path string, parts ...string) (*wshrpc.FileInfo, error) {
	log.Printf("Join: %v", path)
	conn, err := parseConnection(ctx, path)
	if err != nil {
		return nil, err
	}
	return wshclient.RemoteFileJoinCommand(RpcClient, append([]string{conn.Path}, parts...), &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
}

func moveInternal(srcConn, destConn *connparse.Connection, opts *wshrpc.FileCopyOpts) error {
	if srcConn.Host != destConn.Host {
		return fmt.Errorf("move internal, src and dest hosts do not match")
	}
	if opts == nil {
		opts = &wshrpc.FileCopyOpts{}
	}
	timeout := opts.Timeout
	if timeout == 0 {
		timeout = DefaultTimeout.Milliseconds()
	}
	return wshclient.RemoteFileMoveCommand(RpcClient, wshrpc.CommandFileCopyData{SrcUri: srcConn.GetFullURI(), DestUri: destConn.GetFullURI(), Opts: opts}, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(destConn.Host), Timeout: timeout})
}

func copyInternal(srcConn, destConn *connparse.Connection, opts *wshrpc.FileCopyOpts) (bool, error) {
	if opts == nil {
		opts = &wshrpc.FileCopyOpts{}
	}
	timeout := opts.Timeout
	if timeout == 0 {
		timeout = DefaultTimeout.Milliseconds()
	}
	return wshclient.RemoteFileCopyCommand(RpcClient, wshrpc.CommandFileCopyData{SrcUri: srcConn.GetFullURI(), DestUri: destConn.GetFullURI(), Opts: opts}, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(destConn.Host), Timeout: timeout})
}

// FormatUri builds a wsh:// URI for a connection and raw path.
func FormatUri(conn string, path string) string {
	if conn == "" {
		conn = wshrpc.LocalConnName
	}
	return "wsh://" + conn + "/" + path
}

// FileChunk reads up to size bytes starting at offset from a (possibly remote) file.
// Returns the data, the total file size, and modification time in milliseconds.
func FileChunk(ctx context.Context, path string, offset int64, size int) ([]byte, int64, int64, error) {
	conn, err := parseConnection(ctx, path)
	if err != nil {
		return nil, 0, 0, err
	}
	rtn, err := wshclient.RemoteFileChunkCommand(RpcClient, wshrpc.CommandRemoteFileChunkData{
		Path:   conn.Path,
		Offset: offset,
		Size:   size,
	}, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
	if err != nil {
		// Older remote wsh helpers do not know the chunk command: fall back to the
		// long-standing byte-range file stream so downloads still work.
		if strings.Contains(err.Error(), "not found") {
			return fileChunkViaStream(ctx, conn, offset, size)
		}
		return nil, 0, 0, err
	}
	if rtn == nil || rtn.NotFound {
		return nil, 0, 0, fmt.Errorf("file not found: %q", path)
	}
	data, err := base64.StdEncoding.DecodeString(rtn.Data64)
	if err != nil {
		return nil, 0, 0, fmt.Errorf("cannot decode chunk data: %w", err)
	}
	return data, rtn.Size, rtn.ModTime, nil
}

// ArchiveDir asks the remote host to package a directory into a tar.gz temp archive.
// The caller must delete the returned ArchivePath when finished.
func ArchiveDir(ctx context.Context, path string) (*wshrpc.CommandRemoteFolderArchiveRtnData, error) {
	conn, err := parseConnection(ctx, path)
	if err != nil {
		return nil, err
	}
	rtn, err := wshclient.RemoteFolderArchiveCommand(RpcClient, wshrpc.CommandRemoteFolderArchiveData{Path: conn.Path}, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
	if err != nil {
		return nil, err
	}
	if rtn == nil || rtn.NotFound {
		return nil, fmt.Errorf("directory not found: %q", path)
	}
	return rtn, nil
}

func fileChunkViaStream(ctx context.Context, conn *connparse.Connection, offset int64, size int) ([]byte, int64, int64, error) {
	broker := RpcClient.StreamBroker
	if broker == nil {
		return nil, 0, 0, fmt.Errorf("stream broker not available")
	}
	if RpcClientRouteId == "" {
		return nil, 0, 0, fmt.Errorf("no route id available")
	}
	readerRouteId := RpcClientRouteId
	writerRouteId := wshutil.MakeConnectionRouteId(conn.Host)
	reader, streamMeta := broker.CreateStreamReader(readerRouteId, writerRouteId, 256*1024)
	defer reader.Close()
	go func() {
		<-ctx.Done()
		reader.Close()
	}()
	byteRange := fmt.Sprintf("%d-%d", offset, offset+int64(size)-1)
	remoteData := wshrpc.CommandRemoteFileStreamData{
		Path:       conn.Path,
		ByteRange:  byteRange,
		StreamMeta: *streamMeta,
	}
	fileInfo, err := wshclient.RemoteFileStreamCommand(RpcClient, remoteData, &wshrpc.RpcOpts{Route: writerRouteId})
	if err != nil {
		return nil, 0, 0, fmt.Errorf("starting remote file stream: %w", err)
	}
	if fileInfo == nil || fileInfo.NotFound {
		return nil, 0, 0, fmt.Errorf("file not found: %q", conn.Path)
	}
	if fileInfo.IsDir {
		return nil, 0, 0, fmt.Errorf("path is a directory")
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		return nil, 0, 0, fmt.Errorf("reading file stream: %w", err)
	}
	return data, fileInfo.Size, fileInfo.ModTime, nil
}

// WriteAt writes data at offset on a (possibly remote) file. For offset 0 with
// truncate=true the file is recreated, which makes chunked uploads idempotent.
func WriteAt(ctx context.Context, path string, offset int64, data []byte, truncate bool) error {
	conn, err := parseConnection(ctx, path)
	if err != nil {
		return err
	}
	if len(data) > RemoteFileTransferSizeLimit {
		return fmt.Errorf("file chunk size %d exceeds transfer limit of %d bytes", len(data), RemoteFileTransferSizeLimit)
	}
	info := &wshrpc.FileInfo{
		Path: conn.Path,
		Opts: &wshrpc.FileOpts{Truncate: truncate && offset == 0},
	}
	rpcData := wshrpc.FileData{
		Info:   info,
		Data64: base64.StdEncoding.EncodeToString(data),
		At:     &wshrpc.FileDataAt{Offset: offset},
	}
	return wshclient.RemoteWriteFileCommand(RpcClient, rpcData, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
}

// ExtractArchive asks the destination host to extract a tar.gz archive into destPath.
func ExtractArchive(ctx context.Context, archiveUri string, destUri string) error {
	archiveConn, err := parseConnection(ctx, archiveUri)
	if err != nil {
		return err
	}
	destConn, err := parseConnection(ctx, destUri)
	if err != nil {
		return err
	}
	if archiveConn.Host != destConn.Host {
		return fmt.Errorf("archive and destination must be on the same host")
	}
	return wshclient.RemoteExtractArchiveCommand(RpcClient, wshrpc.CommandRemoteExtractArchiveData{
		ArchivePath: archiveConn.Path,
		DestPath:    destConn.Path,
	}, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(destConn.Host)})
}

// Chmod changes the permission bits of a (possibly remote) path.
func Chmod(ctx context.Context, data wshrpc.CommandChmodFileData) error {
	conn, err := parseConnection(ctx, data.Path)
	if err != nil {
		return err
	}
	return wshclient.RemoteChmodCommand(RpcClient, wshrpc.CommandRemoteChmodData{
		Path: conn.Path,
		Mode: data.Mode,
	}, &wshrpc.RpcOpts{Route: wshutil.MakeConnectionRouteId(conn.Host)})
}
