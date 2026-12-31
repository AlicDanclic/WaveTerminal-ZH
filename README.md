# Wave Terminal ZH

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/wave-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./assets/wave-light.png">
    <img alt="Wave Terminal Logo" src="./assets/wave-light.png" width="240">
  </picture>
</p>

<p align="center">
  <strong>基于 Wave Terminal 的汉化分支</strong><br/>
  支持 macOS / Linux / Windows · 简体中文界面 · 可视化设置 · 增强的文件传输与预览
</p>

> 本项目是 [wavetermdev/waveterm](https://github.com/wavetermdev/waveterm) 的非官方分支
> （上游版本 `0.14.6-beta.5`），由 [AlicDanclic](https://github.com/AlicDanclic/WaveTerminal-ZH) 维护。
> 与 Command Line Inc. 无隶属或背书关系；上游版权归 Command Line Inc. 所有，协议见 [License](#license)。

![WaveTerm Screenshot](./assets/wave-screenshot.webp)

## 这是什么

Wave 是一个开源、AI 集成的现代终端，界面由可拖拽的 **Block（块）** 组成：终端、编辑器、Web 浏览器、
文件预览、AI 面板可以自由排布。本项目在其之上做了**简体中文界面**以及一批体验/稳定性改进，
面向中文用户日常开发与远程 SSH 场景。

核心能力：

- **终端块**：多标签、分屏、命令块、Shell 集成、搜索、可点击链接、图片(Sixel)、背景透明
- **SSH 远程**：一键连接、主机指纹校验、多认证方式（密码/私钥/SSH Agent）、**可持久会话**（连接断开后作业继续运行，重连自动接回）、Jump/ProxyJump
- **内置编辑器**：Monaco 编辑器编辑本地/远端文件，语法高亮、内联 Diff
- **文件预览**：本地与远端文件预览——Markdown、图片、音视频、PDF、CSV、目录；支持目录排序、递归搜索
- **文件传输**：`wsh file` / 文件面板上传、下载、打包 zip、跨后端复制；支持大文件与大目录
- **Wave AI**：自带 API Key（OpenAI / Claude / Gemini / Azure…）或本地模型（Ollama、LM Studio），也支持 `wsh ai` 管道
- **小部件与布局**：系统信息、进程查看、传输中心、Web 视图、可保存的窗口/标签布局
- **`wsh` CLI**：从命令行管理工作区、文件、密钥、AI，并在终端会话间共享数据

## 本汉化分支的改动

| 模块 | 说明 |
|---|---|
| **中文界面 (i18n)** | `frontend/i18n/` 零依赖方案：英文原文作 key，缺失自动回退英文；`使用 t()` / `useT()`；自动跟随系统语言，也可在标签栏右键 `Language / 语言` 手动切换并持久化 |
| **可视化设置页** | 编辑 `settings.json` 时默认进入“Minecraft 风格”设置页：左侧分类 + 搜索、开关/分段按钮/滑块/数字/文本/密码/JSON 控件；修改 450ms 防抖自动保存；每项可“恢复默认”；随时切回 **Raw JSON** 编辑同一份文件；未知新增 key 自动归入高级分组 |
| **终端多会话** | 同一终端块内可开多个 shell（`＋`），每个会话独立标签与状态；主/附加会话各自保存终端序列化快照，切换会话不再丢失全屏 TUI（如 Pi Agent）画面 |
| **后台保活与自动重连** | SSH 连接保持 10s 级 keepalive；连接停滞/被 NAT 断开时自动关闭旧连接并后台自动重连（2s→60s 退避）；系统睡眠/唤醒后主动探测并重连；窗口后台/最小化不节流渲染进程，本地 WebSocket 心跳超时自动重连；SSH 持久会话默认开启（`term:durable: true`），断线后远端作业继续运行、重连自动接回 |
| **全屏 TUI 滚动** | 备用屏 + SGR 鼠标上报的应用（Pi Agent、Claude Code 等）滚轮按约 3 行/格转发 SGR 滚轮报告，触控板小步累计不丢；普通 shell 历史仍走 xterm 原生回滚（默认 2000 行，`term:scrollback` 可调） |
| **文件传输增强** | 修复大文件 / 大目录 zip 下载被 21s 写超时中断的问题；下载断流时自动 `resume`（最多 5 次）；目录排序与大小格式化单测；上传兼容旧的前端分块路径 |
| **Xterminal 风格传输** | 后端传输任务队列：下载/上传均 1MB 分块、暂停/继续/失败重试/取消/打开文件夹；默认下载目录/每次询问、按服务器分组、时间戳目录、下载与上传重名询问/覆盖/跳过；下载与上传文件夹均支持 tar.gz 压缩传输 + 对端解压（失败自动降级逐文件）；多选批量下载/删除/修改权限；任务列表持久化（重启后保留，中断任务标记失败可重试）；设置页新增「传输与下载」分组 |
| **下载进度** | 移除右下角下载浮层；下载进度统一显示在 📊 系统面板的「传输中心」，支持筛选、等待中/已暂停状态、速度/剩余时间、清空已完成/全部 |
| **稳定性** | 标签切回前台时终端 `fit + refresh`（WebGL 下先清纹理图集）修复离屏陈旧画面；`SaveTerminalState` 按会话保存且并发安全 |
| **构建/发布** | Windows 交叉编译（cargo-xwin 风格工具链 -> 实际为 zig cc + electron-builder）与便携 zip 打包流程（见 `BUILD.md` / 下方构建说明） |

## 快速开始

### 使用

- 从发布页/本地构建产物获取 **Windows x64 便携版**：解压后双击 `Wave.exe` 即可（内置 Electron 运行时、Go 后端 `wavesrv.x64.exe` 与 `wsh`，无需额外安装运行时）。
- 其他平台可参考上游安装方式，或按下方“从源码构建”生成。
- 首次启动：`任务栏/标签栏` 右键可切换语言；右上角 ⚙ 打开设置（`General` 即本分支的可视化设置页）。
- 数据与配置目录（各平台不同）：
  - Windows 数据：`%LOCALAPPDATA%\waveterm\Data`；配置：`%USERPROFILE%\.config\waveterm`
  - Linux：数据 `$XDG_DATA_HOME/waveterm`（默认 `~/.local/share/waveterm`）；配置 `~/.config/waveterm`
  - macOS：数据 `~/Library/Application Support/waveterm`；配置 `~/.config/waveterm`

### 从源码构建

依赖：**Node.js 22**、**Go 1.26+**、**Zig**（Linux 另需 `zip`；Windows 打包需要 Node 侧 `electron-builder`），其余见 [BUILD.md](BUILD.md)。

```bash
npm install                # 安装前端/Electron 依赖
task init                  # 初始化（需要 Taskfile: https://taskfile.dev）
task dev                   # 开发模式（Vite + Electron 热更新）
task package               # 打包当前平台安装包（输出 make/）
```

Windows x64 交叉构建（Linux 上产出安装/便携包）与手动步骤见 [BUILD.md](BUILD.md)；
本分支的便携包目录结构为：`Wave.exe` + `resources/app.asar` + `resources/app.asar.unpacked/dist/bin/{wavesrv.x64.exe,wsh-*}`。

## 目录结构

```
cmd/            Go 后端入口（server、wsh、generatets/schema 等）
db/             SQLite 数据库迁移与模型
emain/          Electron 主进程（窗口/菜单/IPC/下载/更新器）
frontend/       React 渲染进程（块系统、视图、i18n、设置页…）
pkg/            Go 后端核心（wshrpc、ssh/conncontroller、filestore、jobcontroller…）
tsunami/        Go + 前端 VDOM 框架（内嵌页面）
docs/           文档站（Docusaurus）
schema/         配置 JSON schema
build/          打包资源（图标、脚本）
```

## 贡献

- 提交前请跑通 `npx tsc --noEmit` 与相关 `go test ./pkg/...` / `vitest` 测试。
- 修改 UI 文案请走 `frontend/i18n` 的 `t()`/`useT()`，并在 `frontend/i18n/zh-cn.ts` 补中文译文；
  `tools/i18n/` 下提供了扫描/应用脚本。
- 修改上游文件请保留文件头版权与 `SPDX-License-Identifier: Apache-2.0`，并遵循 Apache-2.0 §4(b) 在修改处注明改动。
- 欢迎 Issue / PR；请先看 [CONTRIBUTING.md](CONTRIBUTING.md) 与上游行为准则。

## 致谢

- 上游项目：[Wave Terminal](https://github.com/wavetermdev/waveterm)（Command Line Inc.）
- 第三方开源依赖列表与许可报告见 [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md)

## License

本项目沿用上游的 **Apache License 2.0**（见 [LICENSE](LICENSE)）。

- 版权与归属声明：`NOTICE` 中为 `Copyright 2025, Command Line Inc.`；源文件头保留原作者版权与 SPDX 标识。
- 分发（源码或二进制）时必须附带 `LICENSE` 副本并保留 `NOTICE` 内容；修改过的上游文件在文件头带 `Modified by AlicDanclic for WaveTerminal-ZH (日期)` 声明（由 `tools/license/add-mod-notice.py` 维护；JSON/Markdown 等无法加注释的文件由 `NOTICE` 覆盖）。
- 本分支新增的源文件版权头为 `Copyright 2026, AlicDanclic` + `SPDX-License-Identifier: Apache-2.0`。
- 本仓库的汉化与增强修改仅作为**非官方分支**提供，不代表 Command Line Inc.；`Wave Terminal` 名称与 Logo 属其各自权利人，Apache-2.0 不授予商标许可。

更完整的许可要求说明见 [NOTICE](NOTICE) 与 [LICENSE](LICENSE)，或查阅 [Apache License 2.0 原文](https://www.apache.org/licenses/LICENSE-2.0)。
