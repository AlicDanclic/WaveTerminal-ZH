// Modified by AlicDanclic for WaveTerminal-ZH (2026-12-24).
import { createBlock, getApi } from "@/app/store/global";
import { t } from "@/i18n/i18n";
import { makeNativeLabel } from "./platformutil";
import { fireAndForget } from "./util";
import { startDownloadTransfer } from "./downloadutil";
import { formatRemoteUri } from "./waveutil";

function beginDownload(conn: string, finfo: FileInfo) {
    const effectiveConn = conn || "local";
    const uri = formatRemoteUri(finfo.path, effectiveConn);
    const name = finfo.name || finfo.path.split("/").filter(Boolean).pop() || "download";
    fireAndForget(async () => {
        try {
            await startDownloadTransfer({ uri, conn: effectiveConn, name, isDir: finfo.isdir });
        } catch (e) {
            console.error("download failed", e);
        }
    });
}

export function addOpenMenuItems(menu: ContextMenuItem[], conn: string, finfo: FileInfo): ContextMenuItem[] {
    if (!finfo) {
        return menu;
    }
    menu.push({
        type: "separator",
    });
    if (!conn) {
        // TODO:  resolve correct host path if connection is WSL
        // if the entry is a directory, reveal it in the file manager, if the entry is a file, reveal its parent directory
        menu.push({
            label: makeNativeLabel(true),
            click: () => {
                getApi().openNativePath(finfo.isdir ? finfo.path : finfo.dir);
            },
        });
        // 本地文件/目录也走统一传输引擎（默认下载目录/冲突询问/进度面板一致）
        menu.push({
            label: finfo.isdir ? t("Download Folder") : t("Download File"),
            click: () => {
                beginDownload("local", finfo);
            },
        });
        // if the entry is a file, open it in the default application
        if (!finfo.isdir) {
            menu.push({
                label: makeNativeLabel(false),
                click: () => {
                    getApi().openNativePath(finfo.path);
                },
            });
        }
    } else {
        menu.push({
            label: finfo.isdir ? t("Download Folder") : t("Download File"),
            click: () => {
                beginDownload(conn, finfo);
            },
        });
    }
    menu.push({
        type: "separator",
    });
    if (!finfo.isdir) {
        menu.push({
            label: t("Open Preview in New Block"),
            click: () =>
                fireAndForget(async () => {
                    const blockDef: BlockDef = {
                        meta: {
                            view: "preview",
                            file: finfo.path,
                            connection: conn,
                        },
                    };
                    await createBlock(blockDef);
                }),
        });
    }
    menu.push({
        label: t("Open Terminal Here"),
        click: () => {
            const termBlockDef: BlockDef = {
                meta: {
                    controller: "shell",
                    view: "term",
                    "cmd:cwd": finfo.isdir ? finfo.path : finfo.dir,
                    connection: conn,
                },
            };
            fireAndForget(() => createBlock(termBlockDef));
        },
    });
    return menu;
}
