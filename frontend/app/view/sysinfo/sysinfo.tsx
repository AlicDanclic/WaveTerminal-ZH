// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0
// Modified by AlicDanclic for WaveTerminal-ZH (2026-12-24).

import { globalStore } from "@/app/store/jotaiStore";
import { makeORef } from "@/app/store/wos";
import * as util from "@/util/util";
import * as Plot from "@observablehq/plot";
import clsx from "clsx";
import dayjs from "dayjs";
import * as htl from "htl";
import * as jotai from "jotai";
import * as React from "react";

import { useDimensionsWithExistingRef } from "@/app/hook/useDimensions";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import type { MetaKeyAtomFnType, WaveEnv, WaveEnvSubset } from "@/app/waveenv/waveenv";
import { t } from "@/i18n/i18n";
import { OverlayScrollbarsComponent, OverlayScrollbarsComponentRef } from "overlayscrollbars-react";
import { computeBarFraction, formatMetricName, formatMetricValue } from "./sysinfo-bars";
import { TransfersPanel } from "./transfers-panel";

export type SysinfoEnv = WaveEnvSubset<{
    rpc: {
        EventReadHistoryCommand: WaveEnv["rpc"]["EventReadHistoryCommand"];
        SetMetaCommand: WaveEnv["rpc"]["SetMetaCommand"];
    };
    atoms: {
        fullConfigAtom: WaveEnv["atoms"]["fullConfigAtom"];
    };
    getConnStatusAtom: WaveEnv["getConnStatusAtom"];
    getBlockMetaKeyAtom: MetaKeyAtomFnType<
        "graph:numpoints" | "sysinfo:type" | "sysinfo:mode" | "connection" | "count"
    >;
}>;

const DefaultNumPoints = 120;

type SysinfoMode = "chart" | "bars" | "transfers";

const DiskMetricRegex = /^disk:(\d+):(percent|used|free|total)$/;

// 把采集端下发的 labels（挂载点名称）转成 plotMeta 条目：
//   disk:<i>:percent -> 百分比条（0..100）
//   disk:<i>:used/free/total -> GB 条（满量程 disk:<i>:total）
function diskMetaFromLabels(labels: Record<string, string>, baseMeta: Map<string, TimeSeriesMeta>): Map<string, TimeSeriesMeta> {
    if (labels == null) {
        return baseMeta;
    }
    const meta = new Map(baseMeta);
    for (const key of Object.keys(labels)) {
        const match = /^disk:(\d+)$/.exec(key);
        if (match == null) {
            continue;
        }
        const prefix = key;
        const label = labels[key];
        const pctKey = `${prefix}:percent`;
        if (!meta.has(pctKey)) {
            meta.set(pctKey, {
                name: label,
                label: "%",
                miny: 0,
                maxy: 100,
                color: "var(--sysinfo-disk-color)",
                decimalPlaces: 0,
            } as TimeSeriesMeta);
        }
        for (const part of ["used", "free", "total"]) {
            const metricKey = `${prefix}:${part}`;
            if (meta.has(metricKey)) {
                continue;
            }
            meta.set(metricKey, {
                name: labels[`${prefix}:used`] ? `${label} ${part}` : label,
                label: "GB",
                miny: 0,
                maxy: `${prefix}:total`,
                color: "var(--sysinfo-disk-color)",
                decimalPlaces: 1,
            } as TimeSeriesMeta);
        }
    }
    return meta;
}

// 从当前数据点里取出所有挂载点的磁盘指标（按编号排序）
function diskMetricsFromData(dataItem: DataItem, suffix: string): string[] {
    if (dataItem == null) {
        return [];
    }
    const keys = Object.keys(dataItem)
        .map((key) => {
            const match = DiskMetricRegex.exec(key);
            return match != null && match[2] === suffix ? { key, idx: parseInt(match[1], 10) } : null;
        })
        .filter((item) => item != null)
        .sort((a, b) => a.idx - b.idx)
        .map((item) => item.key);
    if (keys.length === 0 && suffix === "percent") {
        return ["disk:percent"];
    }
    return keys;
}

type DataItem = {
    ts: number;
    [k: string]: number;
};

function defaultCpuMeta(name: string): TimeSeriesMeta {
    return {
        name: name,
        label: "%",
        miny: 0,
        maxy: 100,
        color: "var(--sysinfo-cpu-color)",
        decimalPlaces: 0,
    };
}

function defaultMemMeta(name: string, maxY: string): TimeSeriesMeta {
    return {
        name: name,
        label: "GB",
        miny: 0,
        maxy: maxY,
        color: "var(--sysinfo-mem-color)",
        decimalPlaces: 1,
    };
}

const PlotTypes: object = {
    CPU: function (_dataItem: DataItem): Array<string> {
        return ["cpu"];
    },
    Mem: function (_dataItem: DataItem): Array<string> {
        return ["mem:used"];
    },
    "CPU + Mem": function (_dataItem: DataItem): Array<string> {
        return ["cpu", "mem:used"];
    },
    Disk: function (_dataItem: DataItem): Array<string> {
        return ["disk:used"];
    },
    "Disk %": function (_dataItem: DataItem): Array<string> {
        return ["disk:percent"];
    },
    "CPU + Mem + Disk": function (_dataItem: DataItem): Array<string> {
        return ["cpu", "mem:used", "disk:percent"];
    },
    "All Disks": function (dataItem: DataItem): Array<string> {
        return diskMetricsFromData(dataItem, "percent");
    },
    "All Disks (GB)": function (dataItem: DataItem): Array<string> {
        return diskMetricsFromData(dataItem, "used");
    },
    "All CPU": function (dataItem: DataItem): Array<string> {
        return Object.keys(dataItem)
            .filter((item) => item.startsWith("cpu") && item != "cpu")
            .sort((a, b) => {
                const valA = parseInt(a.replace("cpu:", ""));
                const valB = parseInt(b.replace("cpu:", ""));
                return valA - valB;
            });
    },
};

function defaultDiskMeta(name: string, maxY: string): TimeSeriesMeta {
    return {
        name: name,
        label: "GB",
        miny: 0,
        maxy: maxY,
        color: "var(--sysinfo-disk-color)",
        decimalPlaces: 1,
    };
}

function defaultPercentMeta(name: string): TimeSeriesMeta {
    return {
        name: name,
        label: "%",
        miny: 0,
        maxy: 100,
        color: "var(--sysinfo-disk-color)",
        decimalPlaces: 0,
    };
}

const DefaultPlotMeta = {
    cpu: defaultCpuMeta("CPU %"),
    "mem:total": defaultMemMeta("Memory Total", "mem:total"),
    "mem:used": defaultMemMeta("Memory Used", "mem:total"),
    "mem:free": defaultMemMeta("Memory Free", "mem:total"),
    "mem:available": defaultMemMeta("Memory Available", "mem:total"),
    "disk:total": defaultDiskMeta("Disk Total", "disk:total"),
    "disk:used": defaultDiskMeta("Disk Used", "disk:total"),
    "disk:free": defaultDiskMeta("Disk Free", "disk:total"),
    "disk:percent": defaultPercentMeta("Disk %"),
};
for (let i = 0; i < 32; i++) {
    DefaultPlotMeta[`cpu:${i}`] = defaultCpuMeta(`Core ${i}`);
}

function convertWaveEventToDataItem(event: Extract<WaveEvent, { event: "sysinfo" }>): DataItem {
    const eventData = event.data;
    if (eventData == null || eventData.ts == null || eventData.values == null) {
        return null;
    }
    const dataItem = { ts: eventData.ts };
    for (const key in eventData.values) {
        dataItem[key] = eventData.values[key];
    }
    return dataItem;
}

class SysinfoViewModel implements ViewModel {
    viewType: string;
    termMode: jotai.Atom<string>;
    htmlElemFocusRef: React.RefObject<HTMLInputElement>;
    blockId: string;
    viewIcon: jotai.Atom<string>;
    viewText: jotai.Atom<string>;
    viewName: jotai.Atom<string>;
    dataAtom: jotai.PrimitiveAtom<Array<DataItem>>;
    addInitialDataAtom: jotai.WritableAtom<unknown, [DataItem[]], void>;
    addContinuousDataAtom: jotai.WritableAtom<unknown, [DataItem], void>;
    incrementCount: jotai.WritableAtom<unknown, [], Promise<void>>;
    loadingAtom: jotai.PrimitiveAtom<boolean>;
    numPoints: jotai.Atom<number>;
    metrics: jotai.Atom<string[]>;
    connection: jotai.Atom<string>;
    manageConnection: jotai.Atom<boolean>;
    filterOutNowsh: jotai.Atom<boolean>;
    connStatus: jotai.Atom<ConnStatus>;
    plotMetaAtom: jotai.PrimitiveAtom<Map<string, TimeSeriesMeta>>;
    endIconButtons: jotai.Atom<IconButtonDecl[]>;
    plotTypeSelectedAtom: jotai.Atom<string>;
    modeAtom: jotai.Atom<SysinfoMode>;
    env: SysinfoEnv;

    constructor({ blockId, waveEnv }: ViewModelInitType) {
        this.viewType = "sysinfo";
        this.blockId = blockId;
        this.env = waveEnv;
        this.addInitialDataAtom = jotai.atom(null, (get, set, points) => {
            const targetLen = get(this.numPoints) + 1;
            try {
                const newDataRaw = [...points];
                if (newDataRaw.length == 0) {
                    return;
                }
                const latestItemTs = newDataRaw[newDataRaw.length - 1]?.ts ?? 0;
                const cutoffTs = latestItemTs - 1000 * targetLen;
                const blankItemTemplate = { ...newDataRaw[newDataRaw.length - 1] };
                for (const key in blankItemTemplate) {
                    blankItemTemplate[key] = NaN;
                }

                const newDataFiltered = newDataRaw.filter((dataItem) => dataItem.ts >= cutoffTs);
                if (newDataFiltered.length == 0) {
                    return;
                }
                const newDataWithGaps: Array<DataItem> = [];
                if (newDataFiltered[0].ts > cutoffTs) {
                    const blankItemStart = { ...blankItemTemplate, ts: cutoffTs };
                    const blankItemEnd = { ...blankItemTemplate, ts: newDataFiltered[0].ts - 1 };
                    newDataWithGaps.push(blankItemStart);
                    newDataWithGaps.push(blankItemEnd);
                }
                newDataWithGaps.push(newDataFiltered[0]);
                for (let i = 1; i < newDataFiltered.length; i++) {
                    const prevIdxItem = newDataFiltered[i - 1];
                    const curIdxItem = newDataFiltered[i];
                    const timeDiff = curIdxItem.ts - prevIdxItem.ts;
                    if (timeDiff > 2000) {
                        const blankItemStart = { ...blankItemTemplate, ts: prevIdxItem.ts + 1, blank: 1 };
                        const blankItemEnd = { ...blankItemTemplate, ts: curIdxItem.ts - 1, blank: 1 };
                        newDataWithGaps.push(blankItemStart);
                        newDataWithGaps.push(blankItemEnd);
                    }
                    newDataWithGaps.push(curIdxItem);
                }
                set(this.dataAtom, newDataWithGaps);
            } catch (e) {
                console.log("Error adding data to sysinfo", e);
            }
        });
        this.addContinuousDataAtom = jotai.atom(null, (get, set, newPoint) => {
            const targetLen = get(this.numPoints) + 1;
            const data = get(this.dataAtom);
            try {
                const latestItemTs = newPoint?.ts ?? 0;
                const cutoffTs = latestItemTs - 1000 * targetLen;
                data.push(newPoint);
                const newData = data.filter((dataItem) => dataItem.ts >= cutoffTs);
                set(this.dataAtom, newData);
            } catch (e) {
                console.log("Error adding data to sysinfo", e);
            }
        });
        this.plotMetaAtom = jotai.atom(new Map(Object.entries(DefaultPlotMeta)));
        this.manageConnection = jotai.atom(true);
        this.filterOutNowsh = jotai.atom(true);
        this.loadingAtom = jotai.atom(true);
        this.numPoints = jotai.atom((get) => {
            const metaNumPoints = get(this.env.getBlockMetaKeyAtom(blockId, "graph:numpoints"));
            if (metaNumPoints == null || metaNumPoints <= 0) {
                return DefaultNumPoints;
            }
            return metaNumPoints;
        });
        this.metrics = jotai.atom((get) => {
            const plotType = get(this.plotTypeSelectedAtom);
            const plotData = get(this.dataAtom);
            try {
                const metrics = PlotTypes[plotType](plotData[plotData.length - 1]);
                if (metrics == null || !Array.isArray(metrics)) {
                    return ["cpu"];
                }
                return metrics;
            } catch (e) {
                return ["cpu"];
            }
        });
        this.modeAtom = jotai.atom((get): SysinfoMode => {
            const mode = get(this.env.getBlockMetaKeyAtom(blockId, "sysinfo:mode"));
            if (mode == "chart") {
                return "chart";
            }
            if (mode == "transfers") {
                return "transfers";
            }
            return "bars";
        });
        this.plotTypeSelectedAtom = jotai.atom((get) => {
            const plotType = get(this.env.getBlockMetaKeyAtom(blockId, "sysinfo:type"));
            if (plotType == null || typeof plotType != "string") {
                return "CPU";
            }
            return plotType;
        });
        this.viewIcon = jotai.atom((get) => {
            return "chart-line"; // should not be hardcoded
        });
        this.viewName = jotai.atom((get) => {
            return get(this.plotTypeSelectedAtom);
        });
        this.incrementCount = jotai.atom(null, async (get, _set) => {
            const count = get(this.env.getBlockMetaKeyAtom(blockId, "count")) ?? 0;
            await this.env.rpc.SetMetaCommand(TabRpcClient, {
                oref: makeORef("block", this.blockId),
                meta: { count: count + 1 },
            });
        });
        this.connection = jotai.atom((get) => {
            const connValue = get(this.env.getBlockMetaKeyAtom(blockId, "connection"));
            if (util.isBlank(connValue)) {
                return "local";
            }
            return connValue;
        });
        this.dataAtom = jotai.atom([]);
        this.loadInitialData();
        this.connStatus = jotai.atom((get) => {
            const connName = get(this.env.getBlockMetaKeyAtom(blockId, "connection"));
            const connAtom = this.env.getConnStatusAtom(connName);
            return get(connAtom);
        });
    }

    get viewComponent(): ViewComponent {
        return SysinfoView;
    }

    async loadInitialData() {
        globalStore.set(this.loadingAtom, true);
        try {
            const numPoints = globalStore.get(this.numPoints);
            const connName = globalStore.get(this.connection);
            const initialData = await this.env.rpc.EventReadHistoryCommand(TabRpcClient, {
                event: "sysinfo",
                scope: connName,
                maxitems: numPoints,
            });
            if (initialData == null) {
                return;
            }
            this.getDefaultData();
            const initialDataItems: DataItem[] = initialData.map(convertWaveEventToDataItem);
            const lastEvent = initialData[initialData.length - 1] as any;
            if (lastEvent?.data?.labels != null) {
                globalStore.set(this.plotMetaAtom, diskMetaFromLabels(lastEvent.data.labels, globalStore.get(this.plotMetaAtom)));
            }
            // splice the initial data into the default data (replacing the newest points)
            //newData.splice(newData.length - initialDataItems.length, initialDataItems.length, ...initialDataItems);
            globalStore.set(this.addInitialDataAtom, initialDataItems);
        } catch (e) {
            console.log("Error loading initial data for sysinfo", e);
        } finally {
            globalStore.set(this.loadingAtom, false);
        }
    }

    getSettingsMenuItems(): ContextMenuItem[] {
        const fullConfig = globalStore.get(this.env.atoms.fullConfigAtom);
        const termThemes = fullConfig?.termthemes ?? {};
        const termThemeKeys = Object.keys(termThemes);
        const plotData = globalStore.get(this.dataAtom);

        termThemeKeys.sort((a, b) => {
            return (termThemes[a]["display:order"] ?? 0) - (termThemes[b]["display:order"] ?? 0);
        });
        const fullMenu: ContextMenuItem[] = [];
        let submenu: ContextMenuItem[];
        if (plotData.length == 0) {
            submenu = [];
        } else {
            submenu = Object.keys(PlotTypes).map((plotType) => {
                const dataTypes = PlotTypes[plotType](plotData[plotData.length - 1]);
                const currentlySelected = globalStore.get(this.plotTypeSelectedAtom);
                const menuItem: ContextMenuItem = {
                    label: plotType,
                    type: "radio",
                    checked: currentlySelected == plotType,
                    click: async () => {
                        await this.env.rpc.SetMetaCommand(TabRpcClient, {
                            oref: makeORef("block", this.blockId),
                            meta: { "graph:metrics": dataTypes, "sysinfo:type": plotType },
                        });
                    },
                };
                return menuItem;
            });
        }

        fullMenu.push({
            label: t("Plot Type"),
            submenu: submenu,
        });
        const currentMode = globalStore.get(this.modeAtom);
        const modeSubmenu: ContextMenuItem[] = [
            {
                label: t("Horizontal Bars"),
                type: "checkbox",
                checked: currentMode == "bars",
                click: async () => {
                    await this.env.rpc.SetMetaCommand(TabRpcClient, {
                        oref: makeORef("block", this.blockId),
                        meta: { "sysinfo:mode": "bars" },
                    });
                },
            },
            {
                label: t("Line Chart"),
                type: "checkbox",
                checked: currentMode == "chart",
                click: async () => {
                    await this.env.rpc.SetMetaCommand(TabRpcClient, {
                        oref: makeORef("block", this.blockId),
                        meta: { "sysinfo:mode": "chart" },
                    });
                },
            },
        ];
        modeSubmenu.push({
            label: t("Transfer Center"),
            type: "checkbox",
            checked: currentMode == "transfers",
            click: async () => {
                await this.env.rpc.SetMetaCommand(TabRpcClient, {
                    oref: makeORef("block", this.blockId),
                    meta: { "sysinfo:mode": "transfers" },
                });
            },
        });
        fullMenu.push({
            label: t("Display Mode"),
            submenu: modeSubmenu,
        });
        fullMenu.push({ type: "separator" });
        return fullMenu;
    }

    getDefaultData(): DataItem[] {
        // set it back one to avoid backwards line being possible
        const numPoints = globalStore.get(this.numPoints);
        const currentTime = Date.now() - 1000;
        const points: DataItem[] = [];
        for (let i = numPoints; i > -1; i--) {
            points.push({ ts: currentTime - i * 1000 });
        }
        return points;
    }
}

const _plotColors = ["#58C142", "#FFC107", "#FF5722", "#2196F3", "#9C27B0", "#00BCD4", "#FFEB3B", "#795548"];

type SysinfoViewProps = {
    blockId: string;
    model: SysinfoViewModel;
};

function resolveDomainBound(value: number | string, dataItem: DataItem): number | undefined {
    if (typeof value == "number") {
        return value;
    } else if (typeof value == "string") {
        return dataItem?.[value];
    } else {
        return undefined;
    }
}

function SysinfoView({ model, blockId }: SysinfoViewProps) {
    const connName = jotai.useAtomValue(model.connection);
    const lastConnName = React.useRef(connName);
    const connStatus = jotai.useAtomValue(model.connStatus);
    const addContinuousData = jotai.useSetAtom(model.addContinuousDataAtom);
    const loading = jotai.useAtomValue(model.loadingAtom);

    React.useEffect(() => {
        if (connStatus?.status != "connected") {
            return;
        }
        if (lastConnName.current !== connName) {
            lastConnName.current = connName;
            model.loadInitialData();
        }
    }, [connStatus.status, connName]);
    React.useEffect(() => {
        const unsubFn = waveEventSubscribeSingle({
            eventType: "sysinfo",
            scope: connName,
            handler: (event) => {
                const loading = globalStore.get(model.loadingAtom);
                if (loading) {
                    return;
                }
                const dataItem = convertWaveEventToDataItem(event);
                const eventLabels = (event as any)?.data?.labels;
                if (eventLabels != null) {
                    globalStore.set(model.plotMetaAtom, diskMetaFromLabels(eventLabels, globalStore.get(model.plotMetaAtom)));
                }
                const prevData = globalStore.get(model.dataAtom);
                const prevLastTs = prevData[prevData.length - 1]?.ts ?? 0;
                if (dataItem.ts - prevLastTs > 2000) {
                    model.loadInitialData();
                } else {
                    addContinuousData(dataItem);
                }
            },
        });
        console.log("subscribe to sysinfo", connName);
        return () => {
            unsubFn();
        };
    }, [connName, addContinuousData]);
    if (connStatus?.status != "connected") {
        return null;
    }
    if (loading) {
        return null;
    }
    return <SysinfoViewInner key={connStatus?.connection ?? "local"} blockId={blockId} model={model} />;
}

type SingleLinePlotProps = {
    plotData: Array<DataItem>;
    yval: string;
    yvalMeta: TimeSeriesMeta;
    blockId: string;
    defaultColor: string;
    title?: boolean;
    sparkline?: boolean;
    targetLen: number;
};

function SingleLinePlot({
    plotData,
    yval,
    yvalMeta,
    blockId,
    defaultColor,
    title = false,
    sparkline = false,
    targetLen,
}: SingleLinePlotProps) {
    const containerRef = React.useRef<HTMLInputElement>(null);
    const domRect = useDimensionsWithExistingRef(containerRef, 300);
    const plotHeight = domRect?.height ?? 0;
    const plotWidth = domRect?.width ?? 0;
    const marks: Plot.Markish[] = [];
    const decimalPlaces = yvalMeta?.decimalPlaces ?? 0;
    let color = yvalMeta?.color;
    if (!color) {
        color = defaultColor;
    }
    marks.push(
        () => htl.svg`<defs>
      <linearGradient id="gradient-${blockId}-${yval}" gradientTransform="rotate(90)">
        <stop offset="0%" stop-color="${color}" stop-opacity="0.7" />
        <stop offset="100%" stop-color="${color}" stop-opacity="0" />
      </linearGradient>
	      </defs>`
    );

    marks.push(
        Plot.lineY(plotData, {
            stroke: color,
            strokeWidth: 2,
            x: "ts",
            y: yval,
        })
    );

    // only add the gradient for single items
    marks.push(
        Plot.areaY(plotData, {
            fill: `url(#gradient-${blockId}-${yval})`,
            x: "ts",
            y: yval,
        })
    );
    if (title) {
        marks.push(
            Plot.text([yvalMeta?.name], {
                frameAnchor: "top-left",
                dx: 4,
                fill: "var(--grey-text-color)",
            })
        );
    }
    const labelY = yvalMeta?.label ?? "?";
    marks.push(
        Plot.ruleX(
            plotData,
            Plot.pointerX({ x: "ts", py: yval, stroke: "var(--grey-text-color)", strokeWidth: 1, strokeDasharray: 2 })
        )
    );
    marks.push(
        Plot.ruleY(
            plotData,
            Plot.pointerX({ px: "ts", y: yval, stroke: "var(--grey-text-color)", strokeWidth: 1, strokeDasharray: 2 })
        )
    );
    marks.push(
        Plot.tip(
            plotData,
            Plot.pointerX({
                x: "ts",
                y: yval,
                fill: "var(--main-bg-color)",
                anchor: "middle",
                dy: -30,
                title: (d) =>
                    `${dayjs.unix(d.ts / 1000).format("HH:mm:ss")} ${Number(d[yval]).toFixed(decimalPlaces)}${labelY}`,
                textPadding: 3,
            })
        )
    );
    marks.push(
        Plot.dot(
            plotData,
            Plot.pointerX({ x: "ts", y: yval, fill: color, r: 3, stroke: "var(--main-text-color)", strokeWidth: 1 })
        )
    );
    const maxY = resolveDomainBound(yvalMeta?.maxy, plotData[plotData.length - 1]) ?? 100;
    const minY = resolveDomainBound(yvalMeta?.miny, plotData[plotData.length - 1]) ?? 0;
    const maxX = plotData[plotData.length - 1].ts;
    const minX = maxX - targetLen * 1000;
    const plot = Plot.plot({
        axis: !sparkline,
        x: {
            grid: true,
            label: "time",
            tickFormat: (d) => `${dayjs.unix(d / 1000).format("HH:mm:ss")}`,
            domain: [minX, maxX],
        },
        y: { label: labelY, domain: [minY, maxY] },
        width: plotWidth,
        height: plotHeight,
        marks: marks,
    });

    React.useEffect(() => {
        containerRef.current.append(plot);

        return () => {
            plot.remove();
        };
    }, [plot, plotWidth, plotHeight]);

    return <div ref={containerRef} className="min-h-[100px]" />;
}

// 横向条形图模式（默认）：只显示「当前值」的进度条，比时间序列节省纵向空间。
type SysinfoBarsProps = {
    plotData: DataItem[];
    yvals: string[];
    plotMeta: Map<string, TimeSeriesMeta>;
};

function SysinfoBarsView({ plotData, yvals, plotMeta }: SysinfoBarsProps) {
    const last = plotData[plotData.length - 1];
    const rows = yvals.map((yval) => {
        const meta = plotMeta.get(yval);
        const maxValue = resolveDomainBound(meta?.maxy, last) ?? 100;
        const minValue = resolveDomainBound(meta?.miny, last) ?? 0;
        const rawValue = last?.[yval];
        return {
            yval,
            name: formatMetricName(yval, meta),
            valueText: formatMetricValue(rawValue, meta),
            frac: computeBarFraction(rawValue, minValue, maxValue),
            color: meta?.color ?? "var(--accent-color)",
            hasValue: Number.isFinite(rawValue),
        };
    });
    // 磁盘指标整组缺失（旧版远端 wsh 不上报 disk:*）时给出明确提示，而不是只留灰条
    const missingDisk = rows.some((row) => row.yval.startsWith("disk:") && !row.hasValue);
    const twoCols = rows.length > 8;
    return (
        <OverlayScrollbarsComponent
            className="flex flex-col flex-grow mb-0 overflow-y-auto"
            options={{ scrollbars: { autoHide: "leave" } }}
        >
            {missingDisk && (
                <div className="px-2 pt-1 text-[11px] leading-[14px]" style={{ color: "var(--secondary-text-color)" }}>
                    {t("Disk metrics not reported by this host (wsh may be out of date)")}
                </div>
            )}
            <div className={clsx("p-2 gap-x-4 gap-y-[6px]", twoCols ? "grid grid-cols-2" : "flex flex-col")}>
                {rows.map((row) => (
                    <div key={`bar-${row.yval}`} className="flex items-center gap-2 min-w-0">
                        <div
                            className="w-[72px] shrink-0 truncate text-[11px] leading-[14px]"
                            style={{ color: "var(--secondary-text-color)" }}
                            title={row.name}
                        >
                            {row.name}
                        </div>
                        <div
                            className="relative h-[10px] flex-1 rounded-[3px] overflow-hidden"
                            style={{ background: "var(--border-color)" }}
                        >
                            <div
                                className="h-full rounded-[3px] transition-[width] duration-300 ease-out"
                                style={{ width: `${(row.frac * 100).toFixed(2)}%`, background: row.color }}
                            />
                        </div>
                        <div
                            className="w-[56px] shrink-0 text-right text-[11px] leading-[14px] tabular-nums"
                            style={{ color: "var(--main-text-color)" }}
                        >
                            {row.valueText}
                        </div>
                    </div>
                ))}
            </div>
        </OverlayScrollbarsComponent>
    );
}

const SysinfoViewInner = React.memo(({ model }: SysinfoViewProps) => {
    const plotData = jotai.useAtomValue(model.dataAtom);
    const yvals = jotai.useAtomValue(model.metrics);
    const plotMeta = jotai.useAtomValue(model.plotMetaAtom);
    const mode = jotai.useAtomValue(model.modeAtom);
    const osRef = React.useRef<OverlayScrollbarsComponentRef>(null);
    const targetLen = jotai.useAtomValue(model.numPoints) + 1;
    if (mode == "transfers") {
        return <TransfersPanel />;
    }
    if (mode == "bars" && plotData && plotData.length > 0) {
        return <SysinfoBarsView plotData={plotData} yvals={yvals} plotMeta={plotMeta} />;
    }
    let title = false;
    let cols2 = false;
    if (yvals.length > 1) {
        title = true;
    }
    if (yvals.length > 2) {
        cols2 = true;
    }

    return (
        <OverlayScrollbarsComponent
            ref={osRef}
            className="flex flex-col flex-grow mb-0 overflow-y-auto"
            options={{ scrollbars: { autoHide: "leave" } }}
        >
            <div
                className={clsx("w-full h-full grid grid-rows-[repeat(auto-fit,minmax(100px,1fr))] gap-[10px]", {
                    "grid-cols-2": cols2,
                })}
            >
                {plotData &&
                    plotData.length > 0 &&
                    yvals.map((yval, _idx) => {
                        return (
                            <SingleLinePlot
                                key={`plot-${model.blockId}-${yval}`}
                                plotData={plotData}
                                yval={yval}
                                yvalMeta={plotMeta.get(yval)}
                                blockId={model.blockId}
                                defaultColor={"var(--accent-color)"}
                                title={title}
                                targetLen={targetLen}
                            />
                        );
                    })}
            </div>
        </OverlayScrollbarsComponent>
    );
});

export { SysinfoViewModel };
