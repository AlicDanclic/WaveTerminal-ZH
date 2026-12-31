// 目录优先排序：目录在前（按名称），文件在后（按名称，数字按数值比较）
export function compareFileInfoForSort(
    a: Pick<FileInfo, "name" | "isdir">,
    b: Pick<FileInfo, "name" | "isdir">
): number {
    const aDir = a?.isdir === true;
    const bDir = b?.isdir === true;
    if (aDir !== bDir) {
        return aDir ? -1 : 1;
    }
    return (a?.name ?? "").localeCompare(b?.name ?? "", undefined, { numeric: true, sensitivity: "base" });
}

// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0
// Modified by AlicDanclic for WaveTerminal-ZH (2026-12-24).

import { ContextMenuModel } from "@/app/store/contextmenu";
import { getApi } from "@/app/store/global";
import { modalsModel } from "@/app/store/modalmodel";
import { RpcApi } from "@/app/store/wshclientapi";
import { modeFromModeStr } from "@/app/modals/permissionsmodal";
import { globalStore } from "@/app/store/jotaiStore";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useWaveEnv } from "@/app/waveenv/waveenv";
import { t } from "@/i18n/i18n";
import { checkKeyPressed, isCharacterKeyEvent } from "@/util/keyutil";
import { PLATFORM, PlatformMacOS } from "@/util/platformutil";
import { addOpenMenuItems } from "@/util/previewutil";
import { fireAndForget } from "@/util/util";
import { startBatchDownloads, startMixedUploads, waitForTransferCompletion } from "@/util/downloadutil";
import { formatRemoteUri } from "@/util/waveutil";
import { offset, useDismiss, useFloating, useInteractions } from "@floating-ui/react";
import {
    Header,
    Row,
    RowData,
    Table,
    createColumnHelper,
    flexRender,
    getCoreRowModel,
    getSortedRowModel,
    useReactTable,
} from "@tanstack/react-table";
import clsx from "clsx";
import { PrimitiveAtom, atom, useAtom, useAtomValue, useSetAtom } from "jotai";
import { OverlayScrollbarsComponent, OverlayScrollbarsComponentRef } from "overlayscrollbars-react";
import React, { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDrag, useDrop } from "react-dnd";
import { quote as shellQuote } from "shell-quote";
import { debounce } from "throttle-debounce";
import "./directorypreview.scss";
import { TransferGauge } from "@/app/element/transfer-gauge";
import { EntryManagerOverlay, EntryManagerOverlayProps, EntryManagerType } from "./entry-manager";
import {
    collectDropItems,
    isUploadCanceled,
    uploadTreeToDir,
    UploadProgress,
    UploadTreeItem,
} from "./upload-util";
import {
    registerTransferCancelHandler,
    transfersAtom,
    unregisterTransferCancelHandler,
    upsertTransfer,
} from "@/app/store/transfers";
import {
    cleanMimetype,
    getBestUnit,
    getLastModifiedTime,
    getSortIcon,
    handleFileDelete,
    handleRename,
    isIconValid,
    makeDirectoryDefaultMenuItems,
    mergeError,
    overwriteError,
} from "./preview-directory-utils";
import { type PreviewModel } from "./preview-model";
import type { PreviewEnv } from "./previewenv";

const PageJumpSize = 20;

interface DirectoryTableHeaderCellProps {
    header: Header<FileInfo, unknown>;
}

function DirectoryTableHeaderCell({ header }: DirectoryTableHeaderCellProps) {
    return (
        <div
            className="dir-table-head-cell"
            key={header.id}
            style={{ width: `calc(var(--header-${header.id}-size) * 1px)` }}
        >
            <div className="dir-table-head-cell-content" onClick={() => header.column.toggleSorting()}>
                {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                {getSortIcon(header.column.getIsSorted())}
            </div>
            <div className="dir-table-head-resize-box">
                <div
                    className="dir-table-head-resize"
                    onMouseDown={header.getResizeHandler()}
                    onTouchStart={header.getResizeHandler()}
                />
            </div>
        </div>
    );
}

declare module "@tanstack/react-table" {
    interface TableMeta<TData extends RowData> {
        updateName: (path: string, isDir: boolean) => void;
        newFile: () => void;
        newDirectory: () => void;
    }
}

interface DirectoryTableProps {
    model: PreviewModel;
    data: FileInfo[];
    search: string;
    focusIndex: number;
    setFocusIndex: (_: number) => void;
    setSearch: (_: string) => void;
    setSelectedPath: (_: string) => void;
    setRefreshVersion: React.Dispatch<React.SetStateAction<number>>;
    entryManagerOverlayPropsAtom: PrimitiveAtom<EntryManagerOverlayProps>;
    newFile: () => void;
    newDirectory: () => void;
}

const columnHelper = createColumnHelper<FileInfo>();

function DirectoryTable({
    model,
    data,
    search,
    focusIndex,
    setFocusIndex,
    setSearch,
    setSelectedPath,
    setRefreshVersion,
    entryManagerOverlayPropsAtom,
    newFile,
    newDirectory,
}: DirectoryTableProps) {
    const env = useWaveEnv<PreviewEnv>();
    const fullConfig = useAtomValue(env.atoms.fullConfigAtom);
    const defaultSort = useAtomValue(env.getSettingsKeyAtom("preview:defaultsort")) ?? "name";
    const setErrorMsg = useSetAtom(model.errorMsgAtom);
    const getIconFromMimeType = useCallback(
        (mimeType: string): string => {
            while (mimeType.length > 0) {
                const icon = fullConfig.mimetypes?.[mimeType]?.icon ?? null;
                if (isIconValid(icon)) {
                    return `fa fa-solid fa-${icon} fa-fw`;
                }
                mimeType = mimeType.slice(0, -1);
            }
            return "fa fa-solid fa-file fa-fw";
        },
        [fullConfig.mimetypes]
    );
    const getIconColor = useCallback(
        (mimeType: string): string => fullConfig.mimetypes?.[mimeType]?.color ?? "inherit",
        [fullConfig.mimetypes]
    );
    const columns = useMemo(
        () => [
            columnHelper.accessor("mimetype", {
                cell: (info) => (
                    <i
                        className={getIconFromMimeType(info.getValue() ?? "")}
                        style={{ color: getIconColor(info.getValue() ?? "") }}
                    ></i>
                ),
                header: () => <span></span>,
                id: "logo",
                size: 25,
                enableSorting: false,
            }),
            columnHelper.accessor("name", {
                cell: (info) => <span className="dir-table-name ellipsis">{info.getValue()}</span>,
                header: () => <span className="dir-table-head-name">{t("Name")}</span>,
                // 目录优先，再按名称排序（自然排序，数字按数值比较）
                sortingFn: (rowA, rowB) => compareFileInfoForSort(rowA.original, rowB.original),
                size: 200,
                minSize: 90,
            }),
            columnHelper.accessor("modestr", {
                cell: (info) => <span className="dir-table-modestr">{info.getValue()}</span>,
                header: () => <span>{t("Perm")}</span>,
                size: 91,
                minSize: 90,
                sortingFn: "alphanumeric",
            }),
            columnHelper.accessor("modtime", {
                cell: (info) => <span className="dir-table-lastmod">{getLastModifiedTime(info.getValue())}</span>,
                header: () => <span>{t("Last Modified")}</span>,
                size: 91,
                minSize: 65,
                sortingFn: "datetime",
            }),
            columnHelper.accessor("size", {
                cell: (info) => <span className="dir-table-size">{getBestUnit(info.getValue())}</span>,
                header: () => <span className="dir-table-head-size">{t("Size")}</span>,
                size: 55,
                minSize: 50,
                sortingFn: "auto",
            }),
            columnHelper.accessor("mimetype", {
                cell: (info) => <span className="dir-table-type ellipsis">{cleanMimetype(info.getValue() ?? "")}</span>,
                header: () => <span className="dir-table-head-type">{t("Type")}</span>,
                size: 97,
                minSize: 97,
                sortingFn: "alphanumeric",
            }),
            columnHelper.accessor("path", {}),
        ],
        [fullConfig]
    );

    const setEntryManagerProps = useSetAtom(entryManagerOverlayPropsAtom);

    const updateName = useCallback(
        (path: string, isDir: boolean) => {
            const fileName = path.split("/").at(-1);
            setEntryManagerProps({
                entryManagerType: EntryManagerType.EditName,
                startingValue: fileName,
                onSave: (newName: string) => {
                    let newPath: string;
                    if (newName !== fileName) {
                        const lastInstance = path.lastIndexOf(fileName);
                        newPath = path.substring(0, lastInstance) + newName;
                        console.log(`replacing ${fileName} with ${newName}: ${path}`);
                        handleRename(model, path, newPath, isDir, setErrorMsg);
                    }
                    setEntryManagerProps(undefined);
                },
            });
        },
        [model, setErrorMsg]
    );

    const initialSorting = defaultSort === "modtime" ? [{ id: "modtime", desc: true }] : [{ id: "name", desc: false }];

    const table = useReactTable({
        data,
        columns,
        columnResizeMode: "onChange",
        getSortedRowModel: getSortedRowModel(),
        getCoreRowModel: getCoreRowModel(),

        initialState: {
            sorting: initialSorting,
            columnVisibility: {
                path: false,
            },
        },
        enableMultiSort: false,
        enableSortingRemoval: false,
        meta: {
            updateName,
            newFile,
            newDirectory,
        },
    });
    const sortingState = table.getState().sorting;
    useEffect(() => {
        const allRows = table.getRowModel()?.flatRows || [];
        setSelectedPath((allRows[focusIndex]?.getValue("path") as string) ?? null);
    }, [focusIndex, data, setSelectedPath, sortingState]);

    const columnSizeVars = useMemo(() => {
        const headers = table.getFlatHeaders();
        const colSizes: { [key: string]: number } = {};
        for (let i = 0; i < headers.length; i++) {
            const header = headers[i]!;
            colSizes[`--header-${header.id}-size`] = header.getSize();
            colSizes[`--col-${header.column.id}-size`] = header.column.getSize();
        }
        return colSizes;
    }, [table.getState().columnSizingInfo]);

    const osRef = useRef<OverlayScrollbarsComponentRef>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const [scrollHeight, setScrollHeight] = useState(0);

    const onScroll = useCallback(
        debounce(2, () => {
            setScrollHeight(osRef.current.osInstance().elements().viewport.scrollTop);
        }),
        []
    );

    const TableComponent = table.getState().columnSizingInfo.isResizingColumn ? MemoizedTableBody : TableBody;

    return (
        <OverlayScrollbarsComponent
            options={{ scrollbars: { autoHide: "leave" } }}
            events={{ scroll: onScroll }}
            className="dir-table"
            style={{ ...columnSizeVars }}
            ref={osRef}
            data-scroll-height={scrollHeight}
        >
            <div className="dir-table-head">
                {table.getHeaderGroups().map((headerGroup) => (
                    <div className="dir-table-head-row" key={headerGroup.id}>
                        {headerGroup.headers.map((header) => (
                            <DirectoryTableHeaderCell key={header.id} header={header} />
                        ))}
                    </div>
                ))}
            </div>
            <TableComponent
                bodyRef={bodyRef}
                model={model}
                data={data}
                table={table}
                search={search}
                focusIndex={focusIndex}
                setFocusIndex={setFocusIndex}
                setSearch={setSearch}
                setSelectedPath={setSelectedPath}
                setRefreshVersion={setRefreshVersion}
                osRef={osRef.current}
            />
        </OverlayScrollbarsComponent>
    );
}

interface TableBodyProps {
    bodyRef: React.RefObject<HTMLDivElement>;
    model: PreviewModel;
    data: Array<FileInfo>;
    table: Table<FileInfo>;
    search: string;
    focusIndex: number;
    setFocusIndex: (_: number) => void;
    setSearch: (_: string) => void;
    setSelectedPath: (_: string) => void;
    setRefreshVersion: React.Dispatch<React.SetStateAction<number>>;
    osRef: OverlayScrollbarsComponentRef;
}

function TableBody({
    bodyRef,
    model,
    table,
    search,
    focusIndex,
    setFocusIndex,
    setSearch,
    setRefreshVersion,
    osRef,
}: TableBodyProps) {
    const searchActive = useAtomValue(model.directorySearchActive);
    const dummyLineRef = useRef<HTMLDivElement>(null);
    const warningBoxRef = useRef<HTMLDivElement>(null);
    const conn = useAtomValue(model.connection);
    const setErrorMsg = useSetAtom(model.errorMsgAtom);
    const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
    const lastSelectedIndexRef = useRef<number | null>(null);

    const allRows = table.getRowModel().flatRows;
    const dotdotRow = allRows.find((row) => row.getValue("name") === "..");
    const otherRows = allRows.filter((row) => row.getValue("name") !== "..");

    const handleSelectRow = useCallback(
        (e: React.MouseEvent, finfo: FileInfo, idx: number, isDotDot: boolean) => {
            setFocusIndex(idx);
            if (isDotDot) {
                setSelectedPaths(new Set());
                lastSelectedIndexRef.current = null;
                return;
            }
            const selectable = otherRows.map((r) => r.original);
            const pos = selectable.findIndex((item) => item.path === finfo.path);
            if (e.shiftKey && lastSelectedIndexRef.current != null && pos >= 0) {
                const start = Math.min(lastSelectedIndexRef.current, pos);
                const end = Math.max(lastSelectedIndexRef.current, pos);
                const next = new Set(e.metaKey || e.ctrlKey ? selectedPaths : []);
                for (let i = start; i <= end; i++) {
                    next.add(selectable[i].path);
                }
                setSelectedPaths(next);
                return;
            }
            if (e.metaKey || e.ctrlKey) {
                const next = new Set(selectedPaths);
                if (next.has(finfo.path)) {
                    next.delete(finfo.path);
                } else {
                    next.add(finfo.path);
                }
                setSelectedPaths(next);
                lastSelectedIndexRef.current = pos;
                return;
            }
            setSelectedPaths(new Set([finfo.path]));
            lastSelectedIndexRef.current = pos;
        },
        [otherRows, selectedPaths, setFocusIndex]
    );

    useEffect(() => {
        if (focusIndex === null || !bodyRef.current || !osRef) {
            return;
        }

        const rowElement = bodyRef.current.querySelector(`[data-rowindex="${focusIndex}"]`) as HTMLDivElement;
        if (!rowElement) {
            return;
        }

        const viewport = osRef.osInstance().elements().viewport;
        const viewportHeight = viewport.offsetHeight;
        const rowRect = rowElement.getBoundingClientRect();
        const parentRect = viewport.getBoundingClientRect();
        const viewportScrollTop = viewport.scrollTop;
        const rowTopRelativeToViewport = rowRect.top - parentRect.top + viewport.scrollTop;
        const rowBottomRelativeToViewport = rowRect.bottom - parentRect.top + viewport.scrollTop;

        if (rowTopRelativeToViewport - 30 < viewportScrollTop) {
            // Row is above the visible area
            let topVal = rowTopRelativeToViewport - 30;
            if (topVal < 0) {
                topVal = 0;
            }
            viewport.scrollTo({ top: topVal });
        } else if (rowBottomRelativeToViewport + 5 > viewportScrollTop + viewportHeight) {
            // Row is below the visible area
            const topVal = rowBottomRelativeToViewport - viewportHeight + 5;
            viewport.scrollTo({ top: topVal });
        }
    }, [focusIndex]);

    const openPermissions = useCallback(
        (items: FileInfo[]) => {
            if (!items || items.length === 0) {
                return;
            }
            const initialMode = modeFromModeStr(items[0].modestr, items[0].isdir);
            modalsModel.pushModal("PermissionsModal", {
                names: items.map((item) => item.name),
                initialMode,
                onApply: async (mode: number) => {
                    const effectiveConn = conn || "local";
                    for (const item of items) {
                        await RpcApi.FileChmodCommand(TabRpcClient, {
                            path: formatRemoteUri(item.path, effectiveConn),
                            mode,
                        });
                    }
                    model.refreshCallback?.();
                },
            });
        },
        [conn, model]
    );

    const handleFileContextMenu = useCallback(
        async (e: any, finfo: FileInfo) => {
            e.preventDefault();
            e.stopPropagation();
            if (finfo == null) {
                return;
            }
            const fileName = finfo.path.split("/").pop();
            const menu: ContextMenuItem[] = [
                {
                    label: t("New File"),
                    click: () => {
                        table.options.meta.newFile();
                    },
                },
                {
                    label: t("New Folder"),
                    click: () => {
                        table.options.meta.newDirectory();
                    },
                },
                {
                    label: t("Rename"),
                    click: () => {
                        table.options.meta.updateName(finfo.path, finfo.isdir);
                    },
                },
                {
                    type: "separator",
                },
                {
                    label: t("Copy File Name"),
                    click: () => fireAndForget(() => navigator.clipboard.writeText(fileName)),
                },
                {
                    label: t("Copy Full File Name"),
                    click: () => fireAndForget(() => navigator.clipboard.writeText(finfo.path)),
                },
                {
                    label: t("Copy File Name (Shell Quoted)"),
                    click: () => fireAndForget(() => navigator.clipboard.writeText(shellQuote([fileName]))),
                },
                {
                    label: t("Copy Full File Name (Shell Quoted)"),
                    click: () => fireAndForget(() => navigator.clipboard.writeText(shellQuote([finfo.path]))),
                },
            ];
            if (finfo.name !== "..") {
                menu.push({
                    label: t("Permissions…"),
                    click: () => openPermissions([finfo]),
                });
            }
            addOpenMenuItems(menu, conn, finfo);
            menu.push(
                {
                    type: "separator",
                },
                {
                    label: t("Default Settings"),
                    submenu: makeDirectoryDefaultMenuItems(model),
                },
                {
                    type: "separator",
                },
                {
                    label: t("Delete"),
                    click: () => handleFileDelete(model, finfo.path, false, setErrorMsg),
                }
            );
            ContextMenuModel.getInstance().showContextMenu(menu, e);
        },
        [setRefreshVersion, conn, openPermissions]
    );

    const handleRowContextMenu = useCallback(
        (e: any, finfo: FileInfo) => {
            if (selectedPaths.size > 1 && selectedPaths.has(finfo.path)) {
                e.preventDefault();
                e.stopPropagation();
                const selectedInfos = otherRows
                    .map((r) => r.original)
                    .filter((item) => selectedPaths.has(item.path));
                const menu: ContextMenuItem[] = [
                    {
                        label: `${t("Download Selected")} (${selectedInfos.length})`,
                        click: () => {
                            const effectiveConn = conn || "local";
                            fireAndForget(() =>
                                startBatchDownloads(
                                    selectedInfos.map((item) => ({
                                        uri: formatRemoteUri(item.path, effectiveConn),
                                        conn: effectiveConn,
                                        name: item.name,
                                        isDir: item.isdir,
                                    }))
                                )
                            );
                        },
                    },
                    {
                        label: `${t("Delete Selected")} (${selectedInfos.length})`,
                        click: () => {
                            fireAndForget(async () => {
                                const names = selectedInfos
                                    .slice(0, 5)
                                    .map((item) => item.name)
                                    .join("\n");
                                const ok = await getApi().showConfirmDialog({
                                    title: t("Delete Selected"),
                                    message: `${t("Delete Selected")} (${selectedInfos.length})`,
                                    detail: selectedInfos.length > 5 ? `${names}\n…` : names,
                                    confirmLabel: t("Delete"),
                                    cancelLabel: t("Cancel"),
                                });
                                if (!ok) {
                                    return;
                                }
                                setSelectedPaths(new Set());
                                lastSelectedIndexRef.current = null;
                                for (const item of selectedInfos) {
                                    handleFileDelete(model, item.path, item.isdir, setErrorMsg);
                                }
                            });
                        },
                    },
                    {
                        label: `${t("Permissions…")} (${selectedInfos.length})`,
                        click: () => openPermissions(selectedInfos),
                    },
                ];
                ContextMenuModel.getInstance().showContextMenu(menu, e);
                return;
            }
            setSelectedPaths(new Set([finfo.path]));
            handleFileContextMenu(e, finfo);
        },
        [selectedPaths, otherRows, conn, handleFileContextMenu, openPermissions]
    );


    return (
        <div className="dir-table-body" ref={bodyRef}>
            {(searchActive || search !== "") && (
                <div className="flex rounded-[3px] py-1 px-2 bg-warning text-black" ref={warningBoxRef}>
                    <span>{search === "" ? "Type to search (Esc to cancel)" : `Searching for "${search}"`}</span>
                    <div
                        className="ml-auto bg-transparent flex justify-center items-center flex-col p-0.5 rounded-md hover:bg-hoverbg focus:bg-hoverbg focus-within:bg-hoverbg cursor-pointer"
                        onClick={() => {
                            setSearch("");
                            globalStore.set(model.directorySearchActive, false);
                        }}
                    >
                        <i className="fa-solid fa-xmark" />
                        <input
                            type="text"
                            value={search}
                            onChange={() => {}}
                            className="w-0 h-0 opacity-0 p-0 border-none pointer-events-none"
                        />
                    </div>
                </div>
            )}
            <div className="dir-table-body-scroll-box">
                <div className="dummy dir-table-body-row" ref={dummyLineRef}>
                    <div className="dir-table-body-cell">dummy-data</div>
                </div>
                {dotdotRow && (
                    <TableRow
                        model={model}
                        row={dotdotRow}
                        focusIndex={focusIndex}
                        setFocusIndex={setFocusIndex}
                        setSearch={setSearch}
                        idx={0}
                        handleFileContextMenu={handleRowContextMenu}
                        handleSelectRow={handleSelectRow}
                        selected={false}
                        isDotDot={true}
                        key="dotdot"
                    />
                )}
                {otherRows.map((row, idx) => (
                    <TableRow
                        model={model}
                        row={row}
                        focusIndex={focusIndex}
                        setFocusIndex={setFocusIndex}
                        setSearch={setSearch}
                        idx={dotdotRow ? idx + 1 : idx}
                        handleFileContextMenu={handleRowContextMenu}
                        handleSelectRow={handleSelectRow}
                        selected={selectedPaths.has(row.original.path)}
                        isDotDot={false}
                        key={idx}
                    />
                ))}
            </div>
        </div>
    );
}

type TableRowProps = {
    model: PreviewModel;
    row: Row<FileInfo>;
    focusIndex: number;
    setFocusIndex: (_: number) => void;
    setSearch: (_: string) => void;
    idx: number;
    handleFileContextMenu: (e: any, finfo: FileInfo) => void;
    handleSelectRow: (e: React.MouseEvent, finfo: FileInfo, idx: number, isDotDot: boolean) => void;
    selected: boolean;
    isDotDot: boolean;
};

function TableRow({
    model,
    row,
    focusIndex,
    setFocusIndex,
    setSearch,
    idx,
    handleFileContextMenu,
    handleSelectRow,
    selected,
    isDotDot,
}: TableRowProps) {
    const dirPath = useAtomValue(model.statFilePath);
    const connection = useAtomValue(model.connection);

    const dragItem: DraggedFile = {
        relName: row.getValue("name") as string,
        absParent: dirPath,
        uri: formatRemoteUri(row.getValue("path") as string, connection),
        isDir: row.original.isdir,
    };
    const [_, drag] = useDrag(
        () => ({
            type: "FILE_ITEM",
            canDrag: true,
            item: () => dragItem,
        }),
        [dragItem]
    );

    const dragRef = useCallback(
        (node: HTMLDivElement | null) => {
            drag(node);
        },
        [drag]
    );

    return (
        <div
            className={clsx("dir-table-body-row", { focused: focusIndex === idx, selected: selected && focusIndex !== idx })}
            data-rowindex={idx}
            onDoubleClick={() => {
                const newFileName = row.getValue("path") as string;
                model.goHistory(newFileName);
                setSearch("");
                globalStore.set(model.directorySearchActive, false);
            }}
            onClick={(e) => handleSelectRow(e, row.original, idx, isDotDot)}
            onContextMenu={(e) => handleFileContextMenu(e, row.original)}
            ref={dragRef}
        >
            {row.getVisibleCells().map((cell) => (
                <div
                    className={clsx("dir-table-body-cell", "col-" + cell.column.id)}
                    key={cell.id}
                    style={{ width: `calc(var(--col-${cell.column.id}-size) * 1px)` }}
                >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </div>
            ))}
        </div>
    );
}

const MemoizedTableBody = React.memo(
    TableBody,
    (prev, next) => prev.table.options.data == next.table.options.data
) as typeof TableBody;

interface DirectoryPreviewProps {
    model: PreviewModel;
}

function DirectoryPreview({ model }: DirectoryPreviewProps) {
    const env = useWaveEnv<PreviewEnv>();
    const [searchText, setSearchText] = useState("");
    const [focusIndex, setFocusIndex] = useState(0);
    const [unfilteredData, setUnfilteredData] = useState<FileInfo[]>([]);
    const showHiddenFiles = useAtomValue(model.showHiddenFiles);
    const [selectedPath, setSelectedPath] = useState("");
    const [refreshVersion, setRefreshVersion] = useAtom(model.refreshVersion);
    const conn = useAtomValue(model.connection);
    const blockData = useAtomValue(model.blockAtom);
    const finfo = useAtomValue(model.statFile);
    const dirPath = finfo?.path;
    const setErrorMsg = useSetAtom(model.errorMsgAtom);
    const uploadInputRef = useRef<HTMLInputElement>(null);
    const uploadFolderInputRef = useRef<HTMLInputElement>(null);
    const [uploads, setUploads] = useState<UploadProgress[]>([]);
    const [uploadBusy, setUploadBusy] = useState(false);
    const [backendUploadIds, setBackendUploadIds] = useState<string[]>([]);
    const allTransfers = useAtomValue(transfersAtom);
    const activeBackendUploads = allTransfers.filter(
        (item) =>
            backendUploadIds.includes(item.id) &&
            (item.state === "waiting" || item.state === "running" || item.state === "paused")
    );
    const [dragOver, setDragOver] = useState(false);

    useEffect(() => {
        model.refreshCallback = () => {
            setRefreshVersion((refreshVersion) => refreshVersion + 1);
        };
        return () => {
            model.refreshCallback = null;
        };
    }, [setRefreshVersion]);

    useEffect(
        () =>
            fireAndForget(async () => {
                const entries: FileInfo[] = [];
                try {
                    const remotePath = await model.formatRemoteUri(dirPath, globalStore.get);
                    const stream = env.rpc.FileListStreamCommand(TabRpcClient, { path: remotePath }, null);
                    for await (const chunk of stream) {
                        if (chunk?.fileinfo) {
                            entries.push(...chunk.fileinfo);
                        }
                    }
                    if (finfo?.dir && finfo?.path !== finfo?.dir) {
                        entries.unshift({
                            name: "..",
                            path: finfo.dir,
                            isdir: true,
                            modtime: new Date().getTime(),
                            mimetype: "directory",
                        });
                    }
                } catch (e) {
                    console.error("Directory Read Error", e);
                    setErrorMsg({
                        status: "Cannot Read Directory",
                        text: `${e}`,
                    });
                }
                setUnfilteredData(entries);
            }),
        [conn, dirPath, refreshVersion]
    );

    const filteredData = useMemo(
        () =>
            unfilteredData?.filter((fileInfo) => {
                if (fileInfo.name == null) {
                    console.log("fileInfo.name is null", fileInfo);
                    return false;
                }
                if (!showHiddenFiles && fileInfo.name.startsWith(".") && fileInfo.name != "..") {
                    return false;
                }
                return fileInfo.name.toLowerCase().includes(searchText);
            }) ?? [],
        [unfilteredData, showHiddenFiles, searchText]
    );

    useEffect(() => {
        model.directoryKeyDownHandler = (waveEvent: WaveKeyboardEvent): boolean => {
            if (checkKeyPressed(waveEvent, "Cmd:f")) {
                globalStore.set(model.directorySearchActive, true);
                return true;
            }
            if (checkKeyPressed(waveEvent, "Escape")) {
                setSearchText("");
                globalStore.set(model.directorySearchActive, false);
                return;
            }
            if (checkKeyPressed(waveEvent, "ArrowUp")) {
                setFocusIndex((idx) => Math.max(idx - 1, 0));
                return true;
            }
            if (checkKeyPressed(waveEvent, "ArrowDown")) {
                setFocusIndex((idx) => Math.min(idx + 1, filteredData.length - 1));
                return true;
            }
            if (checkKeyPressed(waveEvent, "PageUp")) {
                setFocusIndex((idx) => Math.max(idx - PageJumpSize, 0));
                return true;
            }
            if (checkKeyPressed(waveEvent, "PageDown")) {
                setFocusIndex((idx) => Math.min(idx + PageJumpSize, filteredData.length - 1));
                return true;
            }
            if (checkKeyPressed(waveEvent, "Enter")) {
                if (filteredData.length == 0) {
                    return;
                }
                model.goHistory(selectedPath);
                setSearchText("");
                globalStore.set(model.directorySearchActive, false);
                return true;
            }
            if (checkKeyPressed(waveEvent, "Backspace")) {
                if (searchText.length == 0) {
                    return true;
                }
                setSearchText((current) => current.slice(0, -1));
                return true;
            }
            if (
                checkKeyPressed(waveEvent, "Space") &&
                searchText == "" &&
                PLATFORM == PlatformMacOS &&
                !blockData?.meta?.connection
            ) {
                env.electron.onQuicklook(selectedPath);
                return true;
            }
            if (isCharacterKeyEvent(waveEvent)) {
                setSearchText((current) => current + waveEvent.key);
                return true;
            }
            return false;
        };
        return () => {
            model.directoryKeyDownHandler = null;
        };
    }, [filteredData, selectedPath, searchText]);

    useEffect(() => {
        if (filteredData.length != 0 && focusIndex > filteredData.length - 1) {
            setFocusIndex(filteredData.length - 1);
        }
    }, [filteredData]);

    const entryManagerPropsAtom = useState(
        atom<EntryManagerOverlayProps>(null) as PrimitiveAtom<EntryManagerOverlayProps>
    )[0];
    const [entryManagerProps, setEntryManagerProps] = useAtom(entryManagerPropsAtom);

    const { refs, floatingStyles, context } = useFloating({
        open: !!entryManagerProps,
        onOpenChange: () => setEntryManagerProps(undefined),
        middleware: [offset(({ rects }) => -rects.reference.height / 2 - rects.floating.height / 2)],
    });

    const handleDropCopy = useCallback(
        async (data: CommandFileCopyData, isDir: boolean) => {
            try {
                await env.rpc.FileCopyCommand(TabRpcClient, data, { timeout: data.opts.timeout });
            } catch (e) {
                console.warn("Copy failed:", e);
                const copyError = `${e}`;
                const allowRetry = copyError.includes(overwriteError) || copyError.includes(mergeError);
                let errorMsg: ErrorMsg;
                if (allowRetry) {
                    errorMsg = {
                        status: "Confirm Overwrite File(s)",
                        text: "This copy operation will overwrite an existing file. Would you like to continue?",
                        level: "warning",
                        buttons: [
                            {
                                text: "Delete Then Copy",
                                onClick: async () => {
                                    data.opts.overwrite = true;
                                    await handleDropCopy(data, isDir);
                                },
                            },
                            {
                                text: "Sync",
                                onClick: async () => {
                                    data.opts.merge = true;
                                    await handleDropCopy(data, isDir);
                                },
                            },
                        ],
                    };
                } else {
                    errorMsg = {
                        status: "Copy Failed",
                        text: copyError,
                        level: "error",
                    };
                }
                setErrorMsg(errorMsg);
            }
            model.refreshCallback();
        },
        [model.refreshCallback]
    );

    const [, drop] = useDrop(
        () => ({
            accept: "FILE_ITEM", //a name of file drop type
            canDrop: (_, monitor) => {
                const dragItem = monitor.getItem<DraggedFile>();
                // drop if not current dir is the parent directory of the dragged item
                // requires absolute path
                if (monitor.isOver({ shallow: false }) && dragItem.absParent !== dirPath) {
                    return true;
                }
                return false;
            },
            drop: async (draggedFile: DraggedFile, monitor) => {
                if (!monitor.didDrop()) {
                    const timeoutYear = 31536000000; // one year
                    const opts: FileCopyOpts = {
                        timeout: timeoutYear,
                    };
                    const desturi = await model.formatRemoteUri(dirPath, globalStore.get);
                    const data: CommandFileCopyData = {
                        srcuri: draggedFile.uri,
                        desturi,
                        opts,
                    };
                    await handleDropCopy(data, draggedFile.isDir);
                }
            },
            // TODO: mabe add a hover option?
        }),
        [dirPath, model.formatRemoteUri, model.refreshCallback]
    );

    useEffect(() => {
        drop(refs.reference);
    }, [refs.reference]);

    const handleUploadItems = useCallback(
        async (items: UploadTreeItem[]) => {
            if (items.length === 0 || dirPath == null) {
                return;
            }
            setUploadBusy(true);
            // Electron 能拿到本地路径时，统一交给后端传输队列（1MB 分块/暂停/重试）
            const pathItems = items.map((it) => ({
                ...it,
                localPath: getApi().getPathForFile?.(it.file) ?? "",
            }));
            if (pathItems.length > 0 && pathItems.every((it) => it.localPath.length > 0)) {
                try {
                    const effectiveConn = conn || "local";
                    const ids = await startMixedUploads(
                        pathItems.map((it) => ({
                            relPath: it.relPath,
                            localPath: it.localPath,
                        })),
                        effectiveConn,
                        dirPath
                    );
                    setBackendUploadIds(ids);
                    if (ids.length > 0) {
                        await waitForTransferCompletion(ids);
                    }
                } catch (e) {
                    console.log("upload failed", e);
                    setErrorMsg({
                        status: t("Upload Failed"),
                        text: `${e}`,
                        level: "error",
                    });
                } finally {
                    setBackendUploadIds([]);
                    setUploadBusy(false);
                    model.refreshCallback?.();
                }
                return;
            }
            setUploads(items.map((it) => ({ name: it.relPath, loaded: 0, total: it.file.size })));
            // 传输中心：每个文件一条记录；取消任意一条会中止整批
            const batchId = crypto.randomUUID();
            let canceled = false;
            const transferIds = items.map((it, idx) => `${batchId}-${idx}`);
            items.forEach((it, idx) => {
                upsertTransfer({
                    id: transferIds[idx],
                    kind: "upload",
                    name: it.relPath,
                    loaded: 0,
                    total: it.file.size,
                    state: "running",
                });
                registerTransferCancelHandler(transferIds[idx], () => {
                    canceled = true;
                });
            });
            try {
                await uploadTreeToDir(
                    env.rpc as any,
                    TabRpcClient,
                    dirPath,
                    conn ?? "",
                    items,
                    (progress) => {
                        setUploads((prev) => prev.map((item) => (item.name === progress.name ? { ...item, ...progress } : item)));
                        upsertTransfer({
                            id: transferIds[progress.index - 1],
                            kind: "upload",
                            name: progress.name,
                            loaded: progress.loaded,
                            total: progress.total,
                            state: "running",
                        });
                    },
                    undefined,
                    () => canceled
                );
                for (const id of transferIds) {
                    upsertTransfer({ id, state: canceled ? "canceled" : "done" });
                }
            } catch (e) {
                const wasCanceled = canceled || isUploadCanceled(e);
                for (const id of transferIds) {
                    upsertTransfer({ id, state: wasCanceled ? "canceled" : "failed", error: wasCanceled ? undefined : `${e}` });
                }
                if (!wasCanceled) {
                    console.log("upload failed", e);
                    setErrorMsg({
                        status: t("Upload Failed"),
                        text: `${e}`,
                        level: "error",
                    });
                }
            } finally {
                transferIds.forEach(unregisterTransferCancelHandler);
                setUploadBusy(false);
                model.refreshCallback?.();
                setTimeout(() => setUploads([]), 1500);
            }
        },
        [dirPath, conn, env, setErrorMsg, model]
    );

    const handleUploadFiles = useCallback((files: FileList | File[]) => {
        fireAndForget(async () => {
            const list = Array.from(files ?? []) as (File & { webkitRelativePath?: string })[];
            const items = list.map((file) => ({
                file,
                relPath: file.webkitRelativePath && file.webkitRelativePath.length > 0 ? file.webkitRelativePath : file.name,
            }));
            await handleUploadItems(items);
        });
    }, [handleUploadItems]);

    // 本地文件拖入预览目录（HTML5 DnD，区别于内部 FILE_ITEM 拖拽）
    const handleNativeDragOver = useCallback((e: React.DragEvent) => {
        if (e.dataTransfer?.types?.includes("Files")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDragOver(true);
        }
    }, []);

    const handleNativeDragLeave = useCallback((e: React.DragEvent) => {
        if (e.currentTarget === e.target) {
            setDragOver(false);
        }
    }, []);

    const handleNativeDrop = useCallback(
        (e: React.DragEvent) => {
            setDragOver(false);
            if (e.dataTransfer == null || e.dataTransfer.items?.length === 0) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            const dataTransfer = e.dataTransfer;
            fireAndForget(async () => {
                const items = await collectDropItems(dataTransfer);
                await handleUploadItems(items);
            });
        },
        [handleUploadItems]
    );

    const dismiss = useDismiss(context);
    const { getReferenceProps, getFloatingProps } = useInteractions([dismiss]);

    const newFile = useCallback(() => {
        setEntryManagerProps({
            entryManagerType: EntryManagerType.NewFile,
            onSave: (newName: string) => {
                console.log(`newFile: ${newName}`);
                fireAndForget(async () => {
                    await env.rpc.FileCreateCommand(
                        TabRpcClient,
                        {
                            info: {
                                path: await model.formatRemoteUri(`${dirPath}/${newName}`, globalStore.get),
                            },
                        },
                        null
                    );
                    model.refreshCallback();
                });
                setEntryManagerProps(undefined);
            },
        });
    }, [dirPath]);
    const newDirectory = useCallback(() => {
        setEntryManagerProps({
            entryManagerType: EntryManagerType.NewDirectory,
            onSave: (newName: string) => {
                console.log(`newDirectory: ${newName}`);
                fireAndForget(async () => {
                    await env.rpc.FileMkdirCommand(TabRpcClient, {
                        info: {
                            path: await model.formatRemoteUri(`${dirPath}/${newName}`, globalStore.get),
                        },
                    });
                    model.refreshCallback();
                });
                setEntryManagerProps(undefined);
            },
        });
    }, [dirPath]);

    const handleFileContextMenu = useCallback(
        (e: any) => {
            e.preventDefault();
            e.stopPropagation();
            const menu: ContextMenuItem[] = [
                {
                    label: t("New File"),
                    click: () => {
                        newFile();
                    },
                },
                {
                    label: t("New Folder"),
                    click: () => {
                        newDirectory();
                    },
                },
                {
                    label: t("Upload Files…"),
                    click: () => {
                        uploadInputRef.current?.click();
                    },
                },
                {
                    label: t("Upload Folder…"),
                    click: () => {
                        uploadFolderInputRef.current?.click();
                    },
                },
                {
                    type: "separator",
                },
            ];
            addOpenMenuItems(menu, conn, finfo);

            ContextMenuModel.getInstance().showContextMenu(menu, e);
        },
        [setRefreshVersion, conn, newFile, newDirectory, dirPath]
    );

    return (
        <Fragment>
            <div
                ref={refs.setReference}
                className="dir-table-container"
                onChangeCapture={(e) => {
                    const event = e as React.ChangeEvent<HTMLInputElement>;
                    if (!entryManagerProps) {
                        setSearchText(event.target.value.toLowerCase());
                    }
                }}
                {...getReferenceProps()}
                onContextMenu={(e) => handleFileContextMenu(e)}
                onClick={() => setEntryManagerProps(undefined)}
                onDragOver={handleNativeDragOver}
                onDragLeave={handleNativeDragLeave}
                onDrop={handleNativeDrop}
            >
                <input
                    ref={uploadFolderInputRef}
                    type="file"
                    multiple
                    // @ts-ignore webkitdirectory 不在 React 类型里
                    webkitdirectory=""
                    directory=""
                    style={{ display: "none" }}
                    onChange={(e) => {
                        const files = e.target.files;
                        if (files != null && files.length > 0) {
                            handleUploadFiles(files);
                        }
                        e.target.value = "";
                    }}
                />
                <input
                    ref={uploadInputRef}
                    type="file"
                    multiple
                    style={{ display: "none" }}
                    onChange={(e) => {
                        const files = e.target.files;
                        if (files != null && files.length > 0) {
                            handleUploadFiles(files);
                        }
                        e.target.value = "";
                    }}
                />
                {dragOver && (
                    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded border-2 border-dashed border-accent bg-black/30 text-sm text-accent">
                        {t("Drop files to upload")}
                    </div>
                )}
                {(uploadBusy || uploads.length > 0 || activeBackendUploads.length > 0) && (
                    <div className="relative z-[5] mb-1 flex items-center gap-3 px-2 py-1">
                        <TransferGauge
                            percent={(() => {
                                if (uploads.length > 0) {
                                    const totalBytes = uploads.reduce((acc, item) => acc + Math.max(item.total, 0), 0);
                                    const loadedBytes = uploads.reduce(
                                        (acc, item) => acc + Math.min(item.loaded, Math.max(item.total, 0)),
                                        0
                                    );
                                    return totalBytes > 0 ? Math.round((loadedBytes / totalBytes) * 100) : 100;
                                }
                                if (activeBackendUploads.length > 0) {
                                    const totalBytes = activeBackendUploads.reduce(
                                        (acc, item) => acc + Math.max(item.total, 0),
                                        0
                                    );
                                    const loadedBytes = activeBackendUploads.reduce(
                                        (acc, item) => acc + Math.min(item.loaded, Math.max(item.total, 0)),
                                        0
                                    );
                                    return totalBytes > 0 ? Math.round((loadedBytes / totalBytes) * 100) : null;
                                }
                                return null;
                            })()}
                            size={44}
                            label={
                                uploads.length > 1
                                    ? `${t("Uploading")} ${
                                          uploads.filter((u) => u.total > 0 && u.loaded >= u.total).length + 1
                                      }/${uploads.length}`
                                    : t("Uploading")
                            }
                        />
                        <div className="flex min-w-0 flex-1 flex-col gap-[2px] text-[11px]">
                            {uploads.length > 0
                                ? uploads.slice(0, 3).map((item) => {
                                      const pct = item.total > 0 ? Math.round((item.loaded / item.total) * 100) : 100;
                                      return (
                                          <div key={`upload-${item.name}`} className="flex items-center gap-2 min-w-0">
                                              <span
                                                  className="min-w-0 flex-1 truncate"
                                                  style={{ color: "var(--secondary-text-color)" }}
                                                  title={item.name}
                                              >
                                                  {item.name}
                                              </span>
                                              <span
                                                  className="shrink-0 tabular-nums"
                                                  style={{ color: "var(--main-text-color)" }}
                                              >
                                                  {pct}%
                                              </span>
                                          </div>
                                      );
                                  })
                                : activeBackendUploads.slice(0, 3).map((item) => {
                                      const pct = item.total > 0 ? Math.round((item.loaded / item.total) * 100) : null;
                                      return (
                                          <div key={`upload-${item.id}`} className="flex items-center gap-2 min-w-0">
                                              <span
                                                  className="min-w-0 flex-1 truncate"
                                                  style={{ color: "var(--secondary-text-color)" }}
                                                  title={item.name}
                                              >
                                                  {item.name}
                                              </span>
                                              <span
                                                  className="shrink-0 tabular-nums"
                                                  style={{ color: "var(--main-text-color)" }}
                                              >
                                                  {pct != null ? `${pct}%` : "…"}
                                              </span>
                                          </div>
                                      );
                                  })}
                            {(uploads.length > 3 || activeBackendUploads.length > 3) && (
                                <span style={{ color: "var(--secondary-text-color)" }}>
                                    +{Math.max(uploads.length, activeBackendUploads.length) - 3}…
                                </span>
                            )}
                        </div>
                    </div>
                )}
                <DirectoryTable
                    model={model}
                    data={filteredData}
                    search={searchText}
                    focusIndex={focusIndex}
                    setFocusIndex={setFocusIndex}
                    setSearch={setSearchText}
                    setSelectedPath={setSelectedPath}
                    setRefreshVersion={setRefreshVersion}
                    entryManagerOverlayPropsAtom={entryManagerPropsAtom}
                    newFile={newFile}
                    newDirectory={newDirectory}
                />
            </div>
            {entryManagerProps && (
                <EntryManagerOverlay
                    {...entryManagerProps}
                    forwardRef={refs.setFloating}
                    style={floatingStyles}
                    getReferenceProps={getFloatingProps}
                    onCancel={() => setEntryManagerProps(undefined)}
                />
            )}
        </Fragment>
    );
}

export { DirectoryPreview };
