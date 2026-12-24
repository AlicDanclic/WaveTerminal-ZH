// Modified by AlicDanclic for WaveTerminal-ZH (2026-12-24).
import { createBlock, getApi } from "@/app/store/global";
import { t } from "@/i18n/i18n";
import { makeNativeLabel } from "./platformutil";
import { fireAndForget } from "./util";
import { formatRemoteUri } from "./waveutil";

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
        // 本地目录也支持打包下载（走后端 conn:local）
        if (finfo.isdir) {
            menu.push({
                label: t("Download Folder (zip)"),
                click: () => {
                    getApi().downloadDirectory(formatRemoteUri(finfo.path, "local"));
                },
            });
        }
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
        if (finfo.isdir) {
            menu.push({
                label: t("Download Folder (zip)"),
                click: () => {
                    const remoteUri = formatRemoteUri(finfo.path, conn);
                    getApi().downloadDirectory(remoteUri);
                },
            });
        } else {
            menu.push({
                label: t("Download File"),
                click: () => {
                    const remoteUri = formatRemoteUri(finfo.path, conn);
                    getApi().downloadFile(remoteUri);
                },
            });
        }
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
