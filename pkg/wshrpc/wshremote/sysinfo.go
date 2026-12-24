// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0
// Modified by AlicDanclic for WaveTerminal-ZH (2026-12-24).

package wshremote

import (
	"fmt"
	"log"
	"os"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/mem"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshrpc/wshclient"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

const BYTES_PER_GB = 1073741824

func getCpuData(values map[string]float64) {
	percentArr, err := cpu.Percent(0, false)
	if err != nil {
		return
	}
	if len(percentArr) > 0 {
		values[wshrpc.TimeSeries_Cpu] = percentArr[0]
	}
	percentArr, err = cpu.Percent(0, true)
	if err != nil {
		return
	}
	for idx, percent := range percentArr {
		values[wshrpc.TimeSeries_Cpu+":"+strconv.Itoa(idx)] = percent
	}
}

func getMemData(values map[string]float64) {
	memData, err := mem.VirtualMemory()
	if err != nil {
		return
	}
	values["mem:total"] = float64(memData.Total) / BYTES_PER_GB
	values["mem:available"] = float64(memData.Available) / BYTES_PER_GB
	values["mem:used"] = float64(memData.Used) / BYTES_PER_GB
	values["mem:free"] = float64(memData.Free) / BYTES_PER_GB
}

// primaryDiskPath 返回系统主盘路径（Windows 用 SystemDrive，其它用 "/"）
func primaryDiskPath() string {
	if runtime.GOOS == "windows" {
		drive := os.Getenv("SystemDrive")
		if drive == "" {
			drive = "C:"
		}
		return drive + `\\`
	}
	return "/"
}

// isPseudoMount 过滤掉伪文件系统（tmpfs/overlay/snap 等），只保留真实存储
func isPseudoMount(fsType string, mountPoint string) bool {
	switch fsType {
	case "tmpfs", "devtmpfs", "proc", "sysfs", "overlay", "squashfs", "ramfs",
		"autofs", "cgroup", "cgroup2", "debugfs", "tracefs", "securityfs", "pstore",
		"configfs", "fusectl", "mqueue", "hugetlbfs", "bpf", "nsfs":
		return true
	}
	// Linux 上 /snap/*、/var/lib/docker/* 是挂载出来的只读镜像，统计意义不大
	if strings.HasPrefix(mountPoint, "/snap/") || strings.HasPrefix(mountPoint, "/var/lib/docker/") {
		return true
	}
	return false
}

// getDiskData 上报「聚合根分区 + 每个真实挂载点」的存储占用。
//
//	disk:total / disk:used / disk:free / disk:percent        —— 所有挂载点求和（保持向后兼容）
//	disk:<i>:total / disk:<i>:used / disk:<i>:free / disk:<i>:percent —— 第 i 个挂载点
//
// 挂载点名称通过 TimeSeriesData.Labels 下发（如 "disk:0" -> "/data (450GB)"）。
func getDiskData(values map[string]float64, labels map[string]string) {
	partitions, err := disk.Partitions(false)
	if err != nil || len(partitions) == 0 {
		return
	}
	var sumTotal, sumUsed, sumFree float64
	idx := 0
	emit := func(mountPoint string, usage *disk.UsageStat) {
		totalGb := float64(usage.Total) / BYTES_PER_GB
		usedGb := float64(usage.Used) / BYTES_PER_GB
		freeGb := float64(usage.Free) / BYTES_PER_GB
		values[fmt.Sprintf("disk:%d:total", idx)] = totalGb
		values[fmt.Sprintf("disk:%d:used", idx)] = usedGb
		values[fmt.Sprintf("disk:%d:free", idx)] = freeGb
		values[fmt.Sprintf("disk:%d:percent", idx)] = usage.UsedPercent
		if labels != nil {
			labels[fmt.Sprintf("disk:%d", idx)] = fmt.Sprintf("%s (%.0fGB)", mountPoint, totalGb)
			labels[fmt.Sprintf("disk:%d:used", idx)] = fmt.Sprintf("%s 已用", mountPoint)
		}
		sumTotal += totalGb
		sumUsed += usedGb
		sumFree += freeGb
		idx++
	}
	for _, part := range partitions {
		if isPseudoMount(part.Fstype, part.Mountpoint) {
			continue
		}
		usage, usageErr := disk.Usage(part.Mountpoint)
		if usageErr != nil || usage == nil || usage.Total == 0 {
			continue
		}
		emit(part.Mountpoint, usage)
	}
	if idx == 0 {
		// 兜底：所有分区都被过滤/枚举失败（容器 overlay、云镜像、Windows 特殊卷）
		// 时，至少把根分区/系统盘上报出去，避免前端出现「灰条无值」。
		if rootUsage, rootErr := disk.Usage(primaryDiskPath()); rootErr == nil && rootUsage != nil && rootUsage.Total > 0 {
			emit(primaryDiskPath(), rootUsage)
		}
	}
	if idx == 0 {
		return
	}
	values["disk:total"] = sumTotal
	values["disk:used"] = sumUsed
	values["disk:free"] = sumFree
	if sumTotal > 0 {
		values["disk:percent"] = (sumUsed / sumTotal) * 100
	}
}

func generateSingleServerData(client *wshutil.WshRpc, connName string) {
	now := time.Now()
	values := make(map[string]float64)
	labels := make(map[string]string)
	getCpuData(values)
	getMemData(values)
	getDiskData(values, labels)
	tsData := wshrpc.TimeSeriesData{Ts: now.UnixMilli(), Values: values, Labels: labels}
	event := wps.WaveEvent{
		Event:   wps.Event_SysInfo,
		Scopes:  []string{connName},
		Data:    tsData,
		Persist: 1024,
	}
	wshclient.EventPublishCommand(client, event, &wshrpc.RpcOpts{NoResponse: true})
}

func RunSysInfoLoop(client *wshutil.WshRpc, connName string) {
	defer func() {
		log.Printf("sysinfo loop ended conn:%s\n", connName)
	}()
	for {
		generateSingleServerData(client, connName)
		time.Sleep(1 * time.Second)
	}
}
