// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0
// Modified by AlicDanclic for WaveTerminal-ZH (2026-12-24).

package web

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	"github.com/wavetermdev/waveterm/pkg/aiusechat"
	"github.com/wavetermdev/waveterm/pkg/authkey"
	"github.com/wavetermdev/waveterm/pkg/filestore"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/remote/fileshare/wshfs"
	"github.com/wavetermdev/waveterm/pkg/schema"
	"github.com/wavetermdev/waveterm/pkg/service"
	"github.com/wavetermdev/waveterm/pkg/util/fileutil"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshrpc/wshclient"
)

type WebFnType = func(http.ResponseWriter, *http.Request)

const TransparentGif64 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"

// Header constants
const (
	CacheControlHeaderKey     = "Cache-Control"
	CacheControlHeaderNoCache = "no-cache"

	ContentTypeHeaderKey = "Content-Type"
	ContentTypeJson      = "application/json"
	ContentTypeBinary    = "application/octet-stream"

	ContentLengthHeaderKey = "Content-Length"
	LastModifiedHeaderKey  = "Last-Modified"

	WaveZoneFileInfoHeaderKey = "X-ZoneFileInfo"
)

const HttpReadTimeout = 5 * time.Second
const HttpWriteTimeout = 21 * time.Second
const HttpMaxHeaderBytes = 60000
const HttpTimeoutDuration = 21 * time.Second

const WSStateReconnectTime = 30 * time.Second
const WSStatePacketChSize = 20

type WebFnOpts struct {
	AllowCaching bool
	JsonErrors   bool
}

func copyHeaders(dst, src http.Header) {
	for key, values := range src {
		for _, value := range values {
			dst.Add(key, value)
		}
	}
}

type notFoundBlockingResponseWriter struct {
	w       http.ResponseWriter
	status  int
	headers http.Header
}

func (rw *notFoundBlockingResponseWriter) Header() http.Header {
	return rw.headers
}

func (rw *notFoundBlockingResponseWriter) WriteHeader(status int) {
	if status == http.StatusNotFound {
		rw.status = status
		return
	}
	rw.status = status
	copyHeaders(rw.w.Header(), rw.headers)
	rw.w.WriteHeader(status)
}

func (rw *notFoundBlockingResponseWriter) Write(b []byte) (int, error) {
	if rw.status == http.StatusNotFound {
		// Block the write if it's a 404
		return len(b), nil
	}
	if rw.status == 0 {
		rw.WriteHeader(http.StatusOK)
	}
	return rw.w.Write(b)
}

func handleService(w http.ResponseWriter, r *http.Request) {
	bodyData, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, "Unable to read request body", http.StatusBadRequest)
		return
	}
	defer r.Body.Close()
	if r.Method != http.MethodPost {
		http.Error(w, "Invalid request method", http.StatusMethodNotAllowed)
		return
	}
	var webCall service.WebCallType
	err = json.Unmarshal(bodyData, &webCall)
	if err != nil {
		http.Error(w, fmt.Sprintf("invalid request body: %v", err), http.StatusBadRequest)
		return
	}

	rtn := service.CallService(r.Context(), webCall)
	jsonRtn, err := json.Marshal(rtn)
	if err != nil {
		http.Error(w, fmt.Sprintf("error serializing response: %v", err), http.StatusInternalServerError)
		return
	}
	w.Header().Set(ContentTypeHeaderKey, ContentTypeJson)
	w.Header().Set(ContentLengthHeaderKey, fmt.Sprintf("%d", len(jsonRtn)))
	w.WriteHeader(http.StatusOK)
	w.Write(jsonRtn)
}

func marshalReturnValue(data any, err error) []byte {
	var mapRtn = make(map[string]any)
	if err != nil {
		mapRtn["error"] = err.Error()
	} else {
		mapRtn["success"] = true
		mapRtn["data"] = data
	}
	rtn, err := json.Marshal(mapRtn)
	if err != nil {
		return marshalReturnValue(nil, fmt.Errorf("error serializing response: %v", err))
	}
	return rtn
}

func handleWaveFile(w http.ResponseWriter, r *http.Request) {
	zoneId := r.URL.Query().Get("zoneid")
	name := r.URL.Query().Get("name")
	offsetStr := r.URL.Query().Get("offset")
	var offset int64 = 0
	if offsetStr != "" {
		var err error
		offset, err = strconv.ParseInt(offsetStr, 10, 64)
		if err != nil {
			http.Error(w, fmt.Sprintf("invalid offset: %v", err), http.StatusBadRequest)
			return
		}
	}
	if _, err := uuid.Parse(zoneId); err != nil {
		http.Error(w, fmt.Sprintf("invalid zoneid: %v", err), http.StatusBadRequest)
		return
	}
	if name == "" {
		http.Error(w, "name is required", http.StatusBadRequest)
		return

	}
	file, err := filestore.WFS.Stat(r.Context(), zoneId, name)
	if err == fs.ErrNotExist {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err != nil {
		http.Error(w, fmt.Sprintf("error getting file info: %v", err), http.StatusInternalServerError)
		return
	}
	jsonFileBArr, err := json.Marshal(file)
	if err != nil {
		http.Error(w, fmt.Sprintf("error serializing file info: %v", err), http.StatusInternalServerError)
		return
	}
	// can make more efficient by checking modtime + If-Modified-Since headers to allow caching
	dataStartIdx := file.DataStartIdx()
	if offset >= dataStartIdx {
		dataStartIdx = offset
	}
	w.Header().Set(ContentTypeHeaderKey, ContentTypeBinary)
	w.Header().Set(ContentLengthHeaderKey, fmt.Sprintf("%d", file.Size-dataStartIdx))
	w.Header().Set(WaveZoneFileInfoHeaderKey, base64.StdEncoding.EncodeToString(jsonFileBArr))
	w.Header().Set(LastModifiedHeaderKey, time.UnixMilli(file.ModTs).UTC().Format(http.TimeFormat))
	if dataStartIdx >= file.Size {
		w.WriteHeader(http.StatusOK)
		return
	}
	for offset := dataStartIdx; offset < file.Size; offset += filestore.DefaultPartDataSize {
		_, data, err := filestore.WFS.ReadAt(r.Context(), zoneId, name, offset, filestore.DefaultPartDataSize)
		if err != nil {
			if offset == 0 {
				http.Error(w, fmt.Sprintf("error reading file: %v", err), http.StatusInternalServerError)
			} else {
				// nothing to do, the headers have already been sent
				log.Printf("error reading file %s/%s @ %d: %v\n", zoneId, name, offset, err)
			}
			return
		}
		w.Write(data)
	}
}

func serveTransparentGIF(w http.ResponseWriter) {
	gifBytes, _ := base64.StdEncoding.DecodeString(TransparentGif64)
	w.Header().Set("Content-Type", "image/gif")
	w.WriteHeader(http.StatusOK)
	w.Write(gifBytes)
}

func handleLocalStreamFile(w http.ResponseWriter, r *http.Request, path string, no404 bool) {
	http.NewResponseController(w).SetWriteDeadline(time.Time{})
	if no404 {
		log.Printf("streaming file w/no404: %q\n", path)
		// use the custom response writer
		rw := &notFoundBlockingResponseWriter{w: w, headers: http.Header{}}

		// Serve the file using http.ServeFile
		path, err := wavebase.ExpandHomeDir(path)
		if err == nil {
			http.ServeFile(rw, r, filepath.Clean(path))
			// if the file was not found, serve the transparent GIF
			log.Printf("got streamfile status: %d\n", rw.status)
			if rw.status == http.StatusNotFound {
				serveTransparentGIF(w)
			}
		} else {
			serveTransparentGIF(w)
		}
	} else {
		path, err := wavebase.ExpandHomeDir(path)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		http.ServeFile(w, r, path)
	}
}

// openFileStream 打开一个（可带字节区间）的文件流。
// 单文件下载、目录打包下载、图片预览都走这里，保证「声明长度」与「实际读取」一致。
// 调用方负责 Close 返回的 reader。
func openFileStream(ctx context.Context, path string, byteRange string) (io.ReadCloser, *wshrpc.FileInfo, error) {
	writerRouteId, err := wshfs.GetConnectionRouteId(ctx, path)
	if err != nil {
		return nil, nil, err
	}
	bareRpc := wshclient.GetBareRpcClient()
	readerRouteId := wshclient.GetBareRpcClientRouteId()
	reader, streamMeta := bareRpc.StreamBroker.CreateStreamReader(readerRouteId, writerRouteId, 256*1024)
	go func() {
		// 请求中断（用户取消下载）时及时释放远端流
		<-ctx.Done()
		reader.Close()
	}()
	data := wshrpc.CommandFileStreamData{
		Info:       &wshrpc.FileInfo{Path: path},
		ByteRange:  byteRange,
		StreamMeta: *streamMeta,
	}
	fileInfo, err := wshfs.FileStream(ctx, data)
	if err != nil {
		reader.Close()
		return nil, nil, err
	}
	return reader, fileInfo, nil
}

// streamRange 是 stream-file 最终要输出的字节区间（End 为 inclusive）。
// 单独抽成纯函数以便单测：历史上 Content-Length 直接用请求里的 End（未按文件大小夹紧），
// 而实际只能流出真实文件大小的字节，于是「响应头声明长度 > 实际 body」，
// 下载器拿到的就是残缺/坏文件（甚至是 0 字节）。
type streamRange struct {
	Partial bool // true 表示返回 206
	Start   int64
	End     int64 // inclusive
	Length  int64
}

// resolveStreamRange 按 HTTP Range 语义 + 真实文件大小计算最终区间。
// ok=false 表示需要回 416（Range 非法 / 越界 / 无法解析）。
func resolveStreamRange(size int64, rangeHeader string) (sr streamRange, ok bool) {
	sr = streamRange{Partial: false, Start: 0, End: size - 1, Length: size}
	if size == 0 {
		sr.Length = 0
	}
	if rangeHeader == "" {
		return sr, true
	}
	stripped := strings.TrimPrefix(strings.TrimSpace(rangeHeader), "bytes=")
	// bytes=-N：取末尾 N 字节
	if strings.HasPrefix(stripped, "-") {
		n, err := strconv.ParseInt(stripped[1:], 10, 64)
		if err != nil || n <= 0 || size == 0 {
			return streamRange{}, false
		}
		start := size - n
		if start < 0 {
			start = 0
		}
		return streamRange{Partial: true, Start: start, End: size - 1, Length: size - start}, true
	}
	br, err := fileutil.ParseByteRange(stripped)
	if err != nil || br.All {
		return streamRange{}, false
	}
	if size == 0 || br.Start >= size {
		return streamRange{}, false
	}
	end := size - 1
	if !br.OpenEnd && br.End < end {
		end = br.End
	}
	return streamRange{Partial: true, Start: br.Start, End: end, Length: end - br.Start + 1}, true
}

func handleStreamFileFromReader(w http.ResponseWriter, r *http.Request, path string, no404 bool) error {
	startTime := time.Now()
	// 大文件下载会远超 server 的 WriteTimeout（21s）：必须在开流前清掉写截止时间，
	// 否则下载到第 21 秒就被 http.Server 掐断（客户端存下半截文件）。
	// 注意：这次调用要在 stat/open 之前，远程 stat 慢的时候也会吃掉超时预算。
	if err := http.NewResponseController(w).SetWriteDeadline(time.Time{}); err != nil {
		log.Printf("stream-file: cannot clear write deadline: %v\n", err)
	}
	rangeHeader := r.Header.Get("Range")
	log.Printf("stream-file path=%q range=%q\n", path, rangeHeader)

	// 先 stat：拿到准确大小 / 类型 / 是否存在，再决定 200 还是 206，
	// 并保证 404 / 目录 在开流之前处理（否则会把错误文本当成文件内容存盘）。
	fileInfo, statErr := wshfs.Stat(r.Context(), path)
	if statErr != nil {
		log.Printf("stream-file stat-error path=%q err=%v\n", path, statErr)
		if no404 {
			serveTransparentGIF(w)
			return nil
		}
		return statErr
	}
	if fileInfo == nil || fileInfo.NotFound {
		if no404 {
			serveTransparentGIF(w)
			return nil
		}
		http.Error(w, fmt.Sprintf("file not found: %q", path), http.StatusNotFound)
		return nil
	}
	if fileInfo.IsDir {
		http.Error(w, fmt.Sprintf("cannot stream directory: %q", path), http.StatusBadRequest)
		return nil
	}

	sr, rangeOK := resolveStreamRange(fileInfo.Size, rangeHeader)
	if !rangeOK {
		log.Printf("stream-file bad-range path=%q range=%q size=%d\n", path, rangeHeader, fileInfo.Size)
		w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", fileInfo.Size))
		http.Error(w, "range outside of file", http.StatusRequestedRangeNotSatisfiable)
		return nil
	}
	// 发给远端/本地的读取区间与 Content-Length 严格一致（inclusive end）
	dataRange := ""
	if sr.Partial {
		dataRange = fmt.Sprintf("%d-%d", sr.Start, sr.End)
	}

	reader, streamInfo, err := openFileStream(r.Context(), path, dataRange)
	if reader != nil {
		defer reader.Close()
	}
	if err != nil {
		if no404 {
			serveTransparentGIF(w)
			return nil
		}
		return err
	}
	if streamInfo == nil || streamInfo.NotFound {
		if no404 {
			serveTransparentGIF(w)
			return nil
		}
		http.Error(w, fmt.Sprintf("file not found: %q", path), http.StatusNotFound)
		return nil
	}
	if streamInfo.IsDir {
		http.Error(w, fmt.Sprintf("cannot stream directory: %q", path), http.StatusBadRequest)
		return nil
	}
	log.Printf("stream-file headers-ready path=%q size=%d range=%q time-to-headers=%v\n",
		path, fileInfo.Size, dataRange, time.Since(startTime))
	mimeType := fileInfo.MimeType
	if mimeType == "" {
		mimeType = streamInfo.MimeType
	}
	if mimeType != "" {
		w.Header().Set(ContentTypeHeaderKey, mimeType)
	}
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set(ContentLengthHeaderKey, fmt.Sprintf("%d", sr.Length))
	if sr.Partial {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", sr.Start, sr.End, fileInfo.Size))
		w.WriteHeader(http.StatusPartialContent)
	}
	written, copyErr := io.Copy(w, reader)
	if copyErr != nil && r.Context().Err() == nil {
		log.Printf("error streaming file %q: %v (sent %d of %d bytes)\n", path, copyErr, written, sr.Length)
	} else if copyErr == nil && written != sr.Length {
		// 以前这里是静默失败：响应头声明的长度与真正流出的字节不一致，客户端会存下残缺文件。
		log.Printf("stream-file truncated path=%q sent=%d expected=%d\n", path, written, sr.Length)
	}
	return nil
}

func handleStreamLocalFile(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		http.Error(w, "path is required", http.StatusBadRequest)
		return
	}
	no404 := r.URL.Query().Get("no404")
	handleLocalStreamFile(w, r, path, no404 != "")
}

func handleStreamFile(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		http.Error(w, "path is required", http.StatusBadRequest)
		return
	}
	no404 := r.URL.Query().Get("no404")
	// path should already be formatted as a wsh:// URI (e.g. wsh://local/path or wsh://connection/path)
	err := handleStreamFileFromReader(w, r, path, no404 != "")
	if err != nil {
		log.Printf("error streaming file %q: %v\n", path, err)
		http.Error(w, fmt.Sprintf("error streaming file: %v", err), http.StatusInternalServerError)
	}
}

func WriteJsonError(w http.ResponseWriter, errVal error) {
	w.Header().Set(ContentTypeHeaderKey, ContentTypeJson)
	w.WriteHeader(http.StatusOK)
	errMap := make(map[string]interface{})
	errMap["error"] = errVal.Error()
	barr, _ := json.Marshal(errMap)
	w.Write(barr)
}

func WriteJsonSuccess(w http.ResponseWriter, data interface{}) {
	w.Header().Set(ContentTypeHeaderKey, ContentTypeJson)
	rtnMap := make(map[string]interface{})
	rtnMap["success"] = true
	if data != nil {
		rtnMap["data"] = data
	}
	barr, err := json.Marshal(rtnMap)
	if err != nil {
		WriteJsonError(w, err)
		return
	}
	w.WriteHeader(http.StatusOK)
	w.Write(barr)
}

type ClientActiveState struct {
	Fg     bool `json:"fg"`
	Active bool `json:"active"`
	Open   bool `json:"open"`
}

func WebFnWrap(opts WebFnOpts, fn WebFnType) WebFnType {
	return func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			recErr := panichandler.PanicHandler("WebFnWrap", recover())
			if recErr == nil {
				return
			}
			if opts.JsonErrors {
				jsonRtn := marshalReturnValue(nil, recErr)
				w.Header().Set(ContentTypeHeaderKey, ContentTypeJson)
				w.Header().Set(ContentLengthHeaderKey, fmt.Sprintf("%d", len(jsonRtn)))
				w.WriteHeader(http.StatusOK)
				w.Write(jsonRtn)
			} else {
				http.Error(w, recErr.Error(), http.StatusInternalServerError)
			}
		}()
		if !opts.AllowCaching {
			w.Header().Set(CacheControlHeaderKey, CacheControlHeaderNoCache)
		}
		w.Header().Set("Access-Control-Expose-Headers", "X-ZoneFileInfo")

		// Handle CORS preflight OPTIONS requests without auth validation
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusOK)
			return
		}

		err := authkey.ValidateIncomingRequest(r)
		if err != nil {
			w.WriteHeader(http.StatusUnauthorized)
			w.Write([]byte(fmt.Sprintf("error validating authkey: %v", err)))
			return
		}
		fn(w, r)
	}
}

func MakeTCPListener(serviceName string) (net.Listener, error) {
	serverAddr := "127.0.0.1:"
	rtn, err := net.Listen("tcp", serverAddr)
	if err != nil {
		return nil, fmt.Errorf("error creating listener at %v: %v", serverAddr, err)
	}
	log.Printf("Server [%s] listening on %s\n", serviceName, rtn.Addr())
	return rtn, nil
}

func MakeUnixListener() (net.Listener, error) {
	serverAddr := wavebase.GetDomainSocketName()
	os.Remove(serverAddr) // ignore error
	rtn, err := net.Listen("unix", serverAddr)
	if err != nil {
		return nil, fmt.Errorf("error creating listener at %v: %v", serverAddr, err)
	}
	os.Chmod(serverAddr, 0700)
	log.Printf("Server [unix-domain] listening on %s\n", serverAddr)
	return rtn, nil
}

const schemaPrefix = "/schema/"

// blocking
func RunWebServer(listener net.Listener) {
	gr := mux.NewRouter()

	// Streaming routes must be registered before the /wave/ prefix catch-all to bypass TimeoutHandler.
	// http.TimeoutHandler buffers the entire response before flushing, which stalls streaming.
	gr.HandleFunc("/wave/stream-local-file", WebFnWrap(WebFnOpts{AllowCaching: true}, handleStreamLocalFile))
	gr.HandleFunc("/wave/stream-file", WebFnWrap(WebFnOpts{AllowCaching: true}, handleStreamFile))
	gr.PathPrefix("/wave/stream-file/").HandlerFunc(WebFnWrap(WebFnOpts{AllowCaching: true}, handleStreamFile))
	gr.HandleFunc("/wave/stream-dir", WebFnWrap(WebFnOpts{AllowCaching: false}, handleStreamDir))
	gr.HandleFunc("/api/post-chat-message", WebFnWrap(WebFnOpts{AllowCaching: false}, aiusechat.WaveAIPostMessageHandler))

	// Non-streaming /wave/ routes get timeout protection
	waveRouter := mux.NewRouter()
	waveRouter.HandleFunc("/wave/file", WebFnWrap(WebFnOpts{AllowCaching: false}, handleWaveFile))
	waveRouter.HandleFunc("/wave/service", WebFnWrap(WebFnOpts{JsonErrors: true}, handleService))
	waveRouter.HandleFunc("/wave/aichat", WebFnWrap(WebFnOpts{JsonErrors: true, AllowCaching: false}, aiusechat.WaveAIGetChatHandler))

	vdomRouter := mux.NewRouter()
	vdomRouter.HandleFunc("/vdom/{uuid}/{path:.*}", WebFnWrap(WebFnOpts{AllowCaching: true}, handleVDom))

	gr.PathPrefix("/wave/").Handler(http.TimeoutHandler(waveRouter, HttpTimeoutDuration, "Timeout"))
	gr.PathPrefix("/vdom/").Handler(http.TimeoutHandler(vdomRouter, HttpTimeoutDuration, "Timeout"))

	// Other routes without timeout
	gr.PathPrefix(schemaPrefix).Handler(http.StripPrefix(schemaPrefix, schema.GetSchemaHandler()))

	handler := http.Handler(gr)
	if wavebase.IsDevMode() {
		originalHandler := handler
		handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin != "" {
				w.Header().Set("Access-Control-Allow-Origin", origin)
			}
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Session-Id, X-AuthKey, Authorization, X-Requested-With, Accept, x-vercel-ai-ui-message-stream")
			w.Header().Set("Access-Control-Expose-Headers", "X-ZoneFileInfo, Content-Length, Content-Type, x-vercel-ai-ui-message-stream")
			w.Header().Set("Access-Control-Allow-Credentials", "true")

			if r.Method == "OPTIONS" {
				w.WriteHeader(204)
				return
			}

			originalHandler.ServeHTTP(w, r)
		})
	}
	server := &http.Server{
		ReadTimeout:    HttpReadTimeout,
		WriteTimeout:   HttpWriteTimeout,
		MaxHeaderBytes: HttpMaxHeaderBytes,
		Handler:        handler,
	}
	err := server.Serve(listener)
	if err != nil {
		log.Printf("ERROR: %v\n", err)
	}
}
