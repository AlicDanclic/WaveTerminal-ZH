// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

import { getApi } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { applyBackendTask, transfersAtom } from "@/app/store/transfers";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";

export type DownloadRequest = {
    uri: string;
    conn?: string;
    name?: string;
    isDir?: boolean;
};

// Xterminal-style download flow:
//  - backend resolves destination settings / conflicts
//  - frontend handles "ask each time" / conflict prompts through native dialogs
//  - final task runs in the Go transfer engine (1MB chunks, pause/resume/retry)
export async function startDownloadTransfer(req: DownloadRequest): Promise<boolean> {
    let destPath: string | undefined;
    let conflictOverride: string | undefined;
    for (let guard = 0; guard < 8; guard++) {
        const rtn = await RpcApi.TransferStartDownloadCommand(TabRpcClient, {
            uri: req.uri,
            conn: req.conn,
            name: req.name,
            isdir: req.isDir,
            destpath: destPath,
            conflictoverride: conflictOverride,
        });
        if (rtn?.needdecision === "savepath") {
            const chosen = await getApi().showDownloadSaveDialog({
                defaultPath: rtn.suggestedpath,
                isdir: req.isDir,
            });
            if (!chosen) {
                return false;
            }
            destPath = chosen;
            conflictOverride = "overwrite";
            continue;
        }
        if (rtn?.needdecision === "conflict") {
            const choice = await getApi().showDownloadConflictDialog({
                filename: rtn.suggestedname,
                path: rtn.suggestedpath,
            });
            if (!choice || choice === "skip") {
                return false;
            }
            if (choice === "overwrite") {
                conflictOverride = "overwrite";
                continue;
            }
            if (choice === "rename") {
                conflictOverride = "rename";
                continue;
            }
            if (choice === "saveas") {
                const chosen = await getApi().showDownloadSaveDialog({
                    defaultPath: rtn.suggestedpath,
                    isdir: req.isDir,
                });
                if (!chosen) {
                    return false;
                }
                destPath = chosen;
                conflictOverride = "overwrite";
                continue;
            }
        }
        return !!rtn?.task;
    }
    return false;
}

export async function startBatchDownloads(requests: DownloadRequest[]): Promise<void> {
    for (const req of requests) {
        try {
            await startDownloadTransfer(req);
        } catch (e) {
            console.error("download failed", req, e);
        }
    }
}


export type UploadRequest = {
    conn?: string;
    destDir: string;
    relPath: string;
    localPath: string;
};

// Backend chunked upload with conflict prompt (1MB chunks, pause/resume/retry).
export async function startUploadTransfer(req: UploadRequest): Promise<string | null> {
    let conflictOverride: string | undefined;
    for (let guard = 0; guard < 8; guard++) {
        const rtn = await RpcApi.TransferStartUploadCommand(TabRpcClient, {
            conn: req.conn,
            destdir: req.destDir,
            relpath: req.relPath,
            localpath: req.localPath,
            conflictoverride: conflictOverride,
        });
        if (rtn?.needdecision === "conflict") {
            const choice = await getApi().showDownloadConflictDialog({
                filename: rtn.suggestedname,
                path: rtn.suggestedpath,
                forUpload: true,
            });
            if (!choice || choice === "skip") {
                return null;
            }
            conflictOverride = choice === "saveas" ? "rename" : choice;
            continue;
        }
        if (rtn?.skipped) {
            return null;
        }
        if (rtn?.task) {
            applyBackendTask(rtn.task);
            return rtn.task.id;
        }
        return null;
    }
    return null;
}

export type UploadDirRequest = {
    conn?: string;
    destDir: string;
    relPath: string;
    localDir: string;
};

export async function startUploadDirTransfer(req: UploadDirRequest): Promise<string | null> {
    let conflictOverride: string | undefined;
    for (let guard = 0; guard < 8; guard++) {
        const rtn = await RpcApi.TransferStartUploadDirCommand(TabRpcClient, {
            conn: req.conn,
            destdir: req.destDir,
            relpath: req.relPath,
            localdir: req.localDir,
            conflictoverride: conflictOverride,
        });
        if (rtn?.needdecision === "conflict") {
            const choice = await getApi().showDownloadConflictDialog({
                filename: rtn.suggestedname,
                path: rtn.suggestedpath,
                forUpload: true,
            });
            if (!choice || choice === "skip") {
                return null;
            }
            conflictOverride = choice === "saveas" ? "rename" : choice;
            continue;
        }
        if (rtn?.skipped) {
            return null;
        }
        if (rtn?.task) {
            applyBackendTask(rtn.task);
            return rtn.task.id;
        }
        return null;
    }
    return null;
}

function normalizeSlashes(p: string): string {
    return (p ?? "").replace(/\\/g, "/");
}

export function deriveLocalDir(localPath: string, relPath: string): string | null {
    const lp = normalizeSlashes(localPath);
    const rp = normalizeSlashes(relPath);
    const relParts = rp.split("/").filter(Boolean);
    if (relParts.length < 2) {
        return null;
    }
    const parts = lp.split("/");
    const strip = relParts.length - 1;
    if (parts.length <= strip) {
        return null;
    }
    return parts.slice(0, parts.length - strip).join("/");
}

export type UploadSource = {
    localPath: string;
    relPath: string;
};

// Groups folder uploads (relPath has a top-level directory) into backend folder tasks
// (tar.gz compression when enabled) and uploads loose files individually.
export async function startMixedUploads(
    sources: UploadSource[],
    conn: string,
    destDir: string
): Promise<string[]> {
    const ids: string[] = [];
    const folderGroups = new Map<string, UploadSource[]>();
    const looseFiles: UploadSource[] = [];
    for (const src of sources) {
        const rp = normalizeSlashes(src.relPath);
        const top = rp.split("/").filter(Boolean)[0];
        if (rp.includes("/") && top) {
            const list = folderGroups.get(top) ?? [];
            list.push(src);
            folderGroups.set(top, list);
        } else {
            looseFiles.push(src);
        }
    }
    for (const [top, group] of folderGroups) {
        const first = group[0];
        const localDir = deriveLocalDir(first.localPath, first.relPath);
        const lowerDir = localDir ? localDir.toLowerCase() : "";
        const valid =
            localDir != null &&
            group.every((g) => {
                const lp = normalizeSlashes(g.localPath);
                const lpLower = lp.toLowerCase();
                return (
                    (lp.startsWith(localDir + "/") || lpLower.startsWith(lowerDir + "/")) &&
                    normalizeSlashes(g.relPath).startsWith(top + "/")
                );
            });
        if (valid && localDir) {
            try {
                const id = await startUploadDirTransfer({ conn, destDir, relPath: top, localDir });
                if (id) {
                    ids.push(id);
                }
            } catch (e) {
                console.error("folder upload failed", top, e);
            }
        } else {
            for (const g of group) {
                try {
                    const id = await startUploadTransfer({
                        conn,
                        destDir,
                        relPath: g.relPath,
                        localPath: g.localPath,
                    });
                    if (id) {
                        ids.push(id);
                    }
                } catch (e) {
                    console.error("upload failed", g, e);
                }
            }
        }
    }
    for (const f of looseFiles) {
        try {
            const id = await startUploadTransfer({
                conn,
                destDir,
                relPath: f.relPath,
                localPath: f.localPath,
            });
            if (id) {
                ids.push(id);
            }
        } catch (e) {
            console.error("upload failed", f, e);
        }
    }
    return ids;
}

export async function startBatchUploads(requests: UploadRequest[]): Promise<string[]> {
    const ids: string[] = [];
    for (const req of requests) {
        try {
            const id = await startUploadTransfer(req);
            if (id) {
                ids.push(id);
            }
        } catch (e) {
            console.error("upload failed", req, e);
        }
    }
    return ids;
}

// Resolves when all backend tasks reached a terminal state (or were auto-removed).
export function waitForTransferCompletion(ids: string[]): Promise<void> {
    if (ids.length === 0) {
        return Promise.resolve();
    }
    const doneStates = new Set(["done", "failed", "canceled"]);
    return new Promise((resolve) => {
        let unsub: () => void = () => {};
        const check = () => {
            const items = globalStore.get(transfersAtom);
            const pending = ids.filter((id) => {
                const item = items.find((it) => it.id === id);
                if (!item) {
                    // Task was auto-removed after completion.
                    return false;
                }
                return !doneStates.has(item.state);
            });
            if (pending.length === 0) {
                unsub();
                resolve();
            }
        };
        unsub = globalStore.sub(transfersAtom, check);
        check();
    });
}
