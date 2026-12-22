// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { formatRemoteUri } from "@/util/waveutil";

// 预览目录「上传文件」：本地文件 → 远端目录（分块 append，绕过 32MB 单次写上限）

// 注意：前端单条 WebSocket 消息上限 5MB（frontend/app/store/ws.ts: MaxWebSocketSendSize），
// base64 会膨胀 4/3，所以原始分块取 3MB（≈4MB base64），低于上限。
const UploadChunkSize = 3 * 1024 * 1024;

export class UploadCanceledError extends Error {
    constructor() {
        super("upload canceled");
        this.name = "UploadCanceledError";
    }
}

export function isUploadCanceled(err: any): boolean {
    return err instanceof UploadCanceledError || (err != null && err.name === "UploadCanceledError");
}

export type UploadProgress = {
    name: string;
    loaded: number;
    total: number;
};

/** File/Blob 切片转 base64（不带 data: 前缀） */
export function blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const result = String(reader.result ?? "");
            const commaIdx = result.indexOf(",");
            resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = () => reject(reader.error ?? new Error("failed to read file"));
        reader.readAsDataURL(blob);
    });
}

/** 让 Windows/Unix 路径分隔符统一成 "/" */
export function normalizeUploadPath(dir: string): string {
    const norm = (dir ?? "").replace(/\\/g, "/");
    if (norm === "") {
        return "";
    }
    return norm.endsWith("/") ? norm.slice(0, -1) : norm;
}

export type UploadTreeItem = { file: File; relPath: string };

/** 需要创建的父目录（相对目标目录），按层级升序去重；便于单测 */
export function collectDirPaths(items: UploadTreeItem[]): string[] {
    const dirs = new Set<string>();
    for (const item of items) {
        const parts = normalizeUploadPath(item.relPath).split("/").filter((p) => p !== "");
        for (let i = 1; i < parts.length; i++) {
            dirs.add(parts.slice(0, i).join("/"));
        }
    }
    return Array.from(dirs).sort((a, b) => a.split("/").length - b.split("/").length);
}

type EntryReader = {
    readEntries: (cb: (entries: FileSystemEntryLike[]) => void, err?: (e: any) => void) => void;
};

type FileSystemEntryLike = {
    isFile: boolean;
    isDirectory: boolean;
    name: string;
    file?: (cb: (f: File) => void, err?: (e: any) => void) => void;
    createReader?: () => EntryReader;
};

function readAllEntries(reader: EntryReader): Promise<FileSystemEntryLike[]> {
    return new Promise((resolve, reject) => {
        const all: FileSystemEntryLike[] = [];
        const readBatch = () => {
            reader.readEntries(
                (entries) => {
                    if (entries.length === 0) {
                        resolve(all);
                        return;
                    }
                    all.push(...entries);
                    readBatch();
                },
                (err) => reject(err)
            );
        };
        readBatch();
    });
}

async function walkEntry(entry: FileSystemEntryLike, prefix: string, out: UploadTreeItem[]): Promise<void> {
    if (entry.isFile) {
        const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
        out.push({ file, relPath: prefix + entry.name });
        return;
    }
    if (entry.isDirectory && entry.createReader) {
        const entries = await readAllEntries(entry.createReader());
        for (const child of entries) {
            await walkEntry(child, prefix + entry.name + "/", out);
        }
    }
}

/**
 * 把拖入的 DataTransfer 收集成 {file, relPath} 列表。
 * 支持拖入文件夹（webkitGetAsEntry 递归）；不支持时退化为平铺文件列表。
 */
export async function collectDropItems(dataTransfer: DataTransfer | null): Promise<UploadTreeItem[]> {
    if (dataTransfer == null) {
        return [];
    }
    const out: UploadTreeItem[] = [];
    const items = dataTransfer.items;
    if (items != null && items.length > 0 && typeof (items[0] as any).webkitGetAsEntry === "function") {
        const entries: FileSystemEntryLike[] = [];
        for (let i = 0; i < items.length; i++) {
            const entry = (items[i] as any).webkitGetAsEntry?.();
            if (entry != null) {
                entries.push(entry as FileSystemEntryLike);
            }
        }
        if (entries.length > 0) {
            for (const entry of entries) {
                await walkEntry(entry, "", out);
            }
            return out;
        }
    }
    const files = dataTransfer.files;
    for (let i = 0; files != null && i < files.length; i++) {
        const file = files[i] as File & { webkitRelativePath?: string };
        const rel = file.webkitRelativePath && file.webkitRelativePath.length > 0 ? file.webkitRelativePath : file.name;
        out.push({ file, relPath: rel });
    }
    return out;
}

/** 输入框选中的文件列表（input[webkitdirectory] 会带 webkitRelativePath） */
export function collectInputItems(fileList: FileList | null): UploadTreeItem[] {
    const out: UploadTreeItem[] = [];
    for (let i = 0; fileList != null && i < fileList.length; i++) {
        const file = fileList[i] as File & { webkitRelativePath?: string };
        const rel = file.webkitRelativePath && file.webkitRelativePath.length > 0 ? file.webkitRelativePath : file.name;
        out.push({ file, relPath: rel });
    }
    return out;
}

/** 上传一棵文件树：先创建父目录，再逐个分块上传（进度按文件汇报） */
export async function uploadTreeToDir(
    rpc: {
        FileWriteCommand: (client: any, data: FileData, opts?: any) => Promise<void>;
        FileAppendCommand: (client: any, data: FileData, opts?: any) => Promise<void>;
        FileMkdirCommand: (client: any, data: FileData, opts?: any) => Promise<void>;
    },
    client: any,
    dir: string,
    conn: string,
    items: UploadTreeItem[],
    onProgress: (progress: UploadProgress & { index: number; count: number }) => void,
    encode: (blob: Blob) => Promise<string> = blobToBase64,
    shouldCancel?: () => boolean
): Promise<void> {
    const baseDir = normalizeUploadPath(dir);
    // 建目录（已存在会报错，忽略即可）
    for (const relDir of collectDirPaths(items)) {
        try {
            await rpc.FileMkdirCommand(client, {
                info: { path: formatRemoteUri(baseDir + "/" + relDir, conn || "local") },
            } as FileData);
        } catch {
            // 目录已存在等情况直接忽略
        }
    }
    for (let i = 0; i < items.length; i++) {
        if (shouldCancel?.()) {
            throw new UploadCanceledError();
        }
        const item = items[i];
        const destDir = baseDir + "/" + normalizeUploadPath(item.relPath).split("/").slice(0, -1).join("/");
        await uploadFileToDir(
            rpc,
            client,
            destDir.replace(/\/+$/, ""),
            conn,
            item.file,
            (progress) => onProgress({ ...progress, name: item.relPath, index: i + 1, count: items.length }),
            encode,
            shouldCancel
        );
    }
}

/**
 * 上传单个文件到远端目录。
 * @param dir 目标目录（纯路径，不带 wsh:// 前缀）
 * @param conn 连接名（"" 表示本地）
 */
export async function uploadFileToDir(
    rpc: {
        FileWriteCommand: (client: any, data: FileData, opts?: any) => Promise<void>;
        FileAppendCommand: (client: any, data: FileData, opts?: any) => Promise<void>;
    },
    client: any,
    dir: string,
    conn: string,
    file: File,
    onProgress: (progress: UploadProgress) => void,
    encode: (blob: Blob) => Promise<string> = blobToBase64,
    shouldCancel?: () => boolean
): Promise<void> {
    if (shouldCancel?.()) {
        throw new UploadCanceledError();
    }
    const destPath = normalizeUploadPath(dir) + "/" + file.name;
    const destUri = formatRemoteUri(destPath, conn || "local");
    const total = file.size;
    if (total === 0) {
        await rpc.FileWriteCommand(client, {
            info: { path: destUri, opts: { truncate: true } },
            data64: "",
        });
        onProgress({ name: file.name, loaded: 0, total: 0 });
        return;
    }
    for (let offset = 0; offset < total; offset += UploadChunkSize) {
        if (shouldCancel?.()) {
            throw new UploadCanceledError();
        }
        const slice = file.slice(offset, Math.min(offset + UploadChunkSize, total));
        const data64 = await encode(slice);
        const fileData: FileData = {
            info: { path: destUri, opts: offset === 0 ? { truncate: true } : undefined },
            data64,
        };
        if (offset === 0) {
            // 第一块：创建/覆盖（FileWriteCommand 内部会强制 truncate）
            await rpc.FileWriteCommand(client, fileData);
        } else {
            // 后续块：FileAppendCommand（FileWriteCommand 会强制 truncate，会把前面内容冲掉）
            await rpc.FileAppendCommand(client, fileData);
        }
        onProgress({ name: file.name, loaded: Math.min(offset + UploadChunkSize, total), total });
    }
}
