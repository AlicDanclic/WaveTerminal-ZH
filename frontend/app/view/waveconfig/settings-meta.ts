// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

// 设置项元数据：把 schema（只有 type/enum）补成「可视化设置」需要的
// 标签、说明、分组、控件类型与取值范围。
// 约定：label / desc 用英文原文，渲染时统一走 i18n 的 t()。

export type SettingsGroupId =
    | "terminal"
    | "window"
    | "app"
    | "editor"
    | "transfer"
    | "web"
    | "ai"
    | "conn"
    | "updates"
    | "advanced";

export type SettingControl = "toggle" | "select" | "slider" | "number" | "text" | "password" | "json";

export type SettingOption = { value: string; label: string };

export type SettingMeta = {
    key: string;
    group: SettingsGroupId;
    label: string;
    desc?: string;
    control: SettingControl;
    options?: SettingOption[];
    min?: number;
    max?: number;
    step?: number;
    unit?: string;
    placeholder?: string;
};

export type SettingsGroup = {
    id: SettingsGroupId;
    label: string;
    icon: string;
};

export const SETTINGS_GROUPS: SettingsGroup[] = [
    { id: "terminal", label: "Terminal", icon: "fa-terminal" },
    { id: "window", label: "Window & Appearance", icon: "fa-window-maximize" },
    { id: "app", label: "Application", icon: "fa-sliders" },
    { id: "editor", label: "Editor & Preview", icon: "fa-pen-to-square" },
    { id: "transfer", label: "Transfer & Download", icon: "fa-download" },
    { id: "web", label: "Web", icon: "fa-globe" },
    { id: "ai", label: "Wave AI", icon: "fa-wand-magic-sparkles" },
    { id: "conn", label: "Connections", icon: "fa-network-wired" },
    { id: "updates", label: "Updates", icon: "fa-arrows-rotate" },
    { id: "advanced", label: "Advanced", icon: "fa-gears" },
];

export const SETTINGS_META: SettingMeta[] = [
    // ────────────────────────────────────────────── 终端
    {
        key: "term:fontsize",
        group: "terminal",
        label: "Terminal Font Size",
        desc: "Font size in pixels for terminal text.",
        control: "number",
        min: 4,
        max: 64,
        step: 1,
        unit: "px",
    },
    {
        key: "term:fontfamily",
        group: "terminal",
        label: "Terminal Font Family",
        desc: "Font family used by terminal blocks.",
        control: "text",
        placeholder: "Hack",
    },
    {
        key: "term:theme",
        group: "terminal",
        label: "Terminal Theme",
        desc: "Name of the terminal color theme.",
        control: "text",
    },
    {
        key: "term:disablewebgl",
        group: "terminal",
        label: "Use DOM Renderer",
        desc: "Disable WebGL rendering; use the DOM renderer instead.",
        control: "toggle",
    },
    {
        key: "term:scrollback",
        group: "terminal",
        label: "Scrollback Lines",
        desc: "History lines kept in the terminal's normal scrollback (does not apply to full-screen TUI apps).",
        control: "number",
        min: 0,
        max: 100000,
        step: 100,
    },
    {
        key: "term:transparency",
        group: "terminal",
        label: "Terminal Background Transparency",
        desc: "Make the terminal background transparent (0 = opaque, 1 = fully transparent).",
        control: "slider",
        min: 0,
        max: 1,
        step: 0.05,
    },
    {
        key: "term:cursor",
        group: "terminal",
        label: "Cursor Style",
        control: "select",
        options: [
            { value: "block", label: "Block" },
            { value: "underline", label: "Underline" },
            { value: "bar", label: "Bar" },
        ],
    },
    {
        key: "term:cursorblink",
        group: "terminal",
        label: "Blink Cursor",
        control: "toggle",
    },
    {
        key: "term:copyonselect",
        group: "terminal",
        label: "Copy on Select",
        desc: "Automatically copy selected text to the clipboard.",
        control: "toggle",
    },
    {
        key: "term:trimtrailingwhitespace",
        group: "terminal",
        label: "Trim Trailing Whitespace on Copy",
        control: "toggle",
    },
    {
        key: "term:bellsound",
        group: "terminal",
        label: "Bell Sound",
        desc: "Play a sound when the terminal bell rings.",
        control: "toggle",
    },
    {
        key: "term:bellindicator",
        group: "terminal",
        label: "Bell Indicator",
        desc: "Show a visual badge on the block when the bell rings.",
        control: "toggle",
    },
    {
        key: "term:osc52",
        group: "terminal",
        label: "OSC 52 Clipboard Access",
        desc: "Allow programs to write to the system clipboard using OSC 52.",
        control: "select",
        options: [
            { value: "focus", label: "Only When Focused" },
            { value: "always", label: "Always" },
        ],
    },
    {
        key: "term:durable",
        group: "terminal",
        label: "Durable Sessions",
        desc: "Use durable shell sessions for SSH connections by default.",
        control: "toggle",
    },
    {
        key: "term:showsplitbuttons",
        group: "terminal",
        label: "Show New Session Button",
        desc: "Show the + button in the terminal block header to add another shell session.",
        control: "toggle",
    },
    {
        key: "term:allowbracketedpaste",
        group: "terminal",
        label: "Allow Bracketed Paste Mode",
        desc: "Let applications enable bracketed paste (unsafe input warnings).",
        control: "toggle",
    },
    {
        key: "term:shiftenternewline",
        group: "terminal",
        label: "Shift+Enter Inserts Newline",
        control: "toggle",
    },
    {
        key: "term:macoptionismeta",
        group: "terminal",
        label: "macOS Option Key as Meta",
        control: "toggle",
    },
    {
        key: "term:localshellpath",
        group: "terminal",
        label: "Local Shell Path",
        desc: "Path to the shell executable used for local terminals.",
        control: "text",
    },
    {
        key: "term:localshellopts",
        group: "terminal",
        label: "Local Shell Arguments",
        desc: "JSON array of arguments passed to the local shell.",
        control: "json",
        placeholder: '["-l"]',
    },
    {
        key: "term:gitbashpath",
        group: "terminal",
        label: "Git Bash Path",
        desc: "Path to git-bash.exe on Windows.",
        control: "text",
    },

    // ────────────────────────────────────────────── 窗口与外观
    {
        key: "window:fullscreenonlaunch",
        group: "window",
        label: "Fullscreen on Launch",
        control: "toggle",
    },
    {
        key: "window:transparent",
        group: "window",
        label: "Transparent Background",
        control: "toggle",
    },
    {
        key: "window:blur",
        group: "window",
        label: "Blur Background",
        control: "toggle",
    },
    {
        key: "window:opacity",
        group: "window",
        label: "Window Opacity",
        control: "slider",
        min: 0.1,
        max: 1,
        step: 0.05,
    },
    {
        key: "window:bgcolor",
        group: "window",
        label: "Window Background Color",
        control: "text",
        placeholder: "#222222",
    },
    {
        key: "window:reducedmotion",
        group: "window",
        label: "Reduce Motion",
        control: "toggle",
    },
    {
        key: "window:tilegapsize",
        group: "window",
        label: "Gap Between Blocks",
        control: "number",
        min: 0,
        max: 20,
        step: 1,
        unit: "px",
    },
    {
        key: "window:showmenubar",
        group: "window",
        label: "Show Menu Bar",
        control: "toggle",
    },
    {
        key: "window:nativetitlebar",
        group: "window",
        label: "Native Title Bar",
        control: "toggle",
    },
    {
        key: "window:disablehardwareacceleration",
        group: "window",
        label: "Disable Hardware Acceleration",
        desc: "Turn off GPU acceleration (needs a restart).",
        control: "toggle",
    },
    {
        key: "window:maxtabcachesize",
        group: "window",
        label: "Max Cached Tabs",
        desc: "How many background tabs stay alive in cache.",
        control: "number",
        min: 1,
        max: 50,
        step: 1,
    },
    {
        key: "window:magnifiedblockopacity",
        group: "window",
        label: "Magnified Block Opacity",
        control: "slider",
        min: 0,
        max: 1,
        step: 0.05,
    },
    {
        key: "window:magnifiedblocksize",
        group: "window",
        label: "Magnified Block Size",
        control: "slider",
        min: 0.3,
        max: 1,
        step: 0.05,
    },
    {
        key: "window:magnifiedblockblurprimarypx",
        group: "window",
        label: "Magnified Block Blur (Primary)",
        control: "number",
        min: 0,
        max: 100,
        step: 1,
        unit: "px",
    },
    {
        key: "window:magnifiedblockblursecondarypx",
        group: "window",
        label: "Magnified Block Blur (Secondary)",
        control: "number",
        min: 0,
        max: 100,
        step: 1,
        unit: "px",
    },
    {
        key: "window:confirmclose",
        group: "window",
        label: "Confirm on Close",
        control: "toggle",
    },
    {
        key: "window:savelastwindow",
        group: "window",
        label: "Restore Last Window",
        control: "toggle",
    },
    {
        key: "window:dimensions",
        group: "window",
        label: "Window Dimensions",
        desc: "Saved window size and position, e.g. 1200x800.",
        control: "text",
    },
    {
        key: "window:zoom",
        group: "window",
        label: "Window Zoom",
        control: "slider",
        min: 0.5,
        max: 2,
        step: 0.1,
    },

    // ────────────────────────────────────────────── 应用
    {
        key: "app:defaultnewblock",
        group: "app",
        label: "Default New Block",
        desc: "Type of block created by the new-block shortcut.",
        control: "select",
        options: [
            { value: "term", label: "Terminal" },
            { value: "launcher", label: "Launcher" },
        ],
    },
    {
        key: "app:tabbar",
        group: "app",
        label: "Tab Bar Position",
        control: "select",
        options: [
            { value: "top", label: "Top" },
            { value: "left", label: "Left" },
        ],
    },
    {
        key: "app:confirmquit",
        group: "app",
        label: "Confirm on Quit",
        control: "toggle",
    },
    {
        key: "app:hideaibutton",
        group: "app",
        label: "Hide Wave AI Button",
        control: "toggle",
    },
    {
        key: "app:ctrlvpaste",
        group: "app",
        label: "Ctrl+V Pastes",
        desc: "Make Ctrl+V paste in the terminal instead of sending ^V.",
        control: "toggle",
    },
    {
        key: "app:focusfollowscursor",
        group: "app",
        label: "Focus Follows Cursor",
        control: "select",
        options: [
            { value: "off", label: "Off" },
            { value: "on", label: "Always" },
            { value: "term", label: "Terminal Only" },
        ],
    },
    {
        key: "app:disablectrlshiftarrows",
        group: "app",
        label: "Disable Ctrl+Shift+Arrow Shortcuts",
        control: "toggle",
    },
    {
        key: "app:disablectrlshiftdisplay",
        group: "app",
        label: "Disable Ctrl+Shift+Display Shortcuts",
        control: "toggle",
    },
    {
        key: "app:showoverlayblocknums",
        group: "app",
        label: "Show Block Numbers on Ctrl+Shift",
        control: "toggle",
    },
    {
        key: "app:dismissarchitecturewarning",
        group: "app",
        label: "Dismiss Architecture Warning",
        control: "toggle",
    },
    {
        key: "app:globalhotkey",
        group: "app",
        label: "Global Hotkey",
        desc: "System-wide hotkey to show or hide Wave.",
        control: "text",
    },
    {
        key: "feature:waveappbuilder",
        group: "app",
        label: "Enable App Builder",
        control: "toggle",
    },

    // ────────────────────────────────────────────── 编辑器 / 预览
    {
        key: "editor:minimapenabled",
        group: "editor",
        label: "Editor Minimap",
        control: "toggle",
    },
    {
        key: "editor:stickyscrollenabled",
        group: "editor",
        label: "Editor Sticky Scroll",
        control: "toggle",
    },
    {
        key: "editor:wordwrap",
        group: "editor",
        label: "Editor Word Wrap",
        control: "toggle",
    },
    {
        key: "editor:fontsize",
        group: "editor",
        label: "Editor Font Size",
        control: "number",
        min: 6,
        max: 48,
        step: 1,
        unit: "px",
    },
    {
        key: "editor:inlinediff",
        group: "editor",
        label: "Inline Diff in Editor",
        control: "toggle",
    },
    {
        key: "markdown:fontsize",
        group: "editor",
        label: "Markdown Font Size",
        control: "number",
        min: 6,
        max: 48,
        step: 1,
        unit: "px",
    },
    {
        key: "markdown:fixedfontsize",
        group: "editor",
        label: "Markdown Fixed Font Size",
        control: "number",
        min: 6,
        max: 48,
        step: 1,
        unit: "px",
    },
    {
        key: "preview:showhiddenfiles",
        group: "editor",
        label: "Show Hidden Files",
        control: "toggle",
    },
    {
        key: "preview:defaultsort",
        group: "editor",
        label: "Preview Default Sort",
        control: "select",
        options: [
            { value: "name", label: "Name" },
            { value: "modtime", label: "Modified Time" },
        ],
    },

    // ────────────────────────────────────────────── 文件传输 / 下载
    {
        key: "download:savepath",
        group: "transfer",
        label: "Download Save Directory",
        desc: "Default directory for downloaded files. Leave empty to use the system Downloads folder.",
        control: "text",
        placeholder: "~/Downloads",
    },
    {
        key: "download:askeachtime",
        group: "transfer",
        label: "Ask Where to Save Each Download",
        desc: "Show a save dialog before every download instead of saving to the default directory.",
        control: "toggle",
    },
    {
        key: "download:conflict",
        group: "transfer",
        label: "File Conflict Handling",
        desc: "What to do when a file with the same name already exists at the destination.",
        control: "select",
        options: [
            { value: "ask", label: "Ask Every Time" },
            { value: "overwrite", label: "Overwrite" },
            { value: "skip", label: "Skip" },
        ],
    },
    {
        key: "download:groupbyserver",
        group: "transfer",
        label: "Group Downloads by Server",
        desc: "Create a subdirectory named after the connection for each server's downloads.",
        control: "toggle",
    },
    {
        key: "download:addtimestamp",
        group: "transfer",
        label: "Add Timestamp Directory",
        desc: "Include a timestamp folder in the download path to avoid name conflicts.",
        control: "toggle",
    },
    {
        key: "download:autoremovecompleted",
        group: "transfer",
        label: "Remove Completed Downloads Automatically",
        desc: "Remove download tasks from the transfer list after they finish.",
        control: "toggle",
    },
    {
        key: "upload:conflict",
        group: "transfer",
        label: "Upload Conflict Handling",
        desc: "What to do when the destination already has a file with the same name.",
        control: "select",
        options: [
            { value: "ask", label: "Ask Every Time" },
            { value: "overwrite", label: "Overwrite" },
            { value: "skip", label: "Skip" },
        ],
    },
    {
        key: "upload:autoremovecompleted",
        group: "transfer",
        label: "Remove Completed Uploads Automatically",
        desc: "Remove upload tasks from the transfer list after they finish.",
        control: "toggle",
    },
    {
        key: "transfer:compressfolders",
        group: "transfer",
        label: "Compress Folder Transfers",
        desc: "Package remote folders with tar before downloading and extract them locally.",
        control: "toggle",
    },
    {
        key: "transfer:maxconcurrent",
        group: "transfer",
        label: "Concurrent Transfers",
        desc: "Maximum number of transfers running at the same time.",
        control: "number",
        min: 1,
        max: 16,
        step: 1,
    },

    // ────────────────────────────────────────────── Web
    {
        key: "web:openlinksinternally",
        group: "web",
        label: "Open Links Inside Wave",
        control: "toggle",
    },
    {
        key: "web:defaulturl",
        group: "web",
        label: "Default Web URL",
        control: "text",
    },
    {
        key: "web:defaultsearch",
        group: "web",
        label: "Default Search URL",
        desc: "Use {query} as the search term placeholder.",
        control: "text",
    },

    // ────────────────────────────────────────────── Wave AI
    {
        key: "ai:preset",
        group: "ai",
        label: "Default AI Preset",
        control: "text",
    },
    {
        key: "ai:apitype",
        group: "ai",
        label: "AI API Type",
        desc: "For example openai, anthropic or google.",
        control: "text",
    },
    {
        key: "ai:model",
        group: "ai",
        label: "AI Model",
        control: "text",
    },
    {
        key: "ai:baseurl",
        group: "ai",
        label: "AI Base URL",
        control: "text",
    },
    {
        key: "ai:apiversion",
        group: "ai",
        label: "AI API Version",
        control: "text",
    },
    {
        key: "ai:orgid",
        group: "ai",
        label: "AI Organization ID",
        control: "text",
    },
    {
        key: "ai:name",
        group: "ai",
        label: "AI Provider Name",
        control: "text",
    },
    {
        key: "ai:apitoken",
        group: "ai",
        label: "AI API Token",
        desc: "Stored in plain text in settings.json — prefer the Secrets tab.",
        control: "password",
    },
    {
        key: "ai:maxtokens",
        group: "ai",
        label: "AI Max Tokens",
        control: "number",
        min: 100,
        max: 200000,
        step: 100,
    },
    {
        key: "ai:timeoutms",
        group: "ai",
        label: "AI Request Timeout",
        control: "number",
        min: 1000,
        max: 300000,
        step: 1000,
        unit: "ms",
    },
    {
        key: "ai:proxyurl",
        group: "ai",
        label: "AI Proxy URL",
        control: "text",
    },
    {
        key: "ai:fontsize",
        group: "ai",
        label: "AI Panel Font Size",
        control: "number",
        min: 6,
        max: 48,
        step: 1,
        unit: "px",
    },
    {
        key: "ai:fixedfontsize",
        group: "ai",
        label: "AI Panel Fixed Font Size",
        control: "number",
        min: 6,
        max: 48,
        step: 1,
        unit: "px",
    },
    {
        key: "waveai:defaultmode",
        group: "ai",
        label: "Default AI Mode",
        control: "text",
    },

    // ────────────────────────────────────────────── 连接
    {
        key: "conn:askbeforewshinstall",
        group: "conn",
        label: "Ask Before Installing wsh",
        desc: "Ask before installing the wsh helper on remote hosts.",
        control: "toggle",
    },
    {
        key: "conn:wshenabled",
        group: "conn",
        label: "Enable wsh on Connections",
        control: "toggle",
    },
    {
        key: "conn:localhostdisplayname",
        group: "conn",
        label: "Localhost Display Name",
        control: "text",
    },

    // ────────────────────────────────────────────── 更新
    {
        key: "autoupdate:enabled",
        group: "updates",
        label: "Automatic Updates",
        control: "toggle",
    },
    {
        key: "autoupdate:installonquit",
        group: "updates",
        label: "Install Updates on Quit",
        control: "toggle",
    },
    {
        key: "autoupdate:intervalms",
        group: "updates",
        label: "Update Check Interval",
        control: "number",
        min: 60000,
        max: 86400000,
        step: 60000,
        unit: "ms",
    },
    {
        key: "autoupdate:channel",
        group: "updates",
        label: "Update Channel",
        control: "select",
        options: [
            { value: "latest", label: "Latest" },
            { value: "beta", label: "Beta" },
        ],
    },

    // ────────────────────────────────────────────── 高级
    {
        key: "telemetry:enabled",
        group: "advanced",
        label: "Enable Telemetry",
        control: "toggle",
    },
    {
        key: "debug:webglstatus",
        group: "advanced",
        label: "Show WebGL Status Button",
        control: "toggle",
    },
    {
        key: "debug:pprofport",
        group: "advanced",
        label: "pprof Port",
        control: "number",
        min: 0,
        max: 65535,
        step: 1,
    },
    {
        key: "debug:pprofmemprofilerate",
        group: "advanced",
        label: "pprof Memory Profile Rate",
        control: "number",
        min: 0,
        max: 1000000,
        step: 1,
    },
    {
        key: "tab:preset",
        group: "advanced",
        label: "Tab Preset",
        control: "text",
    },
    {
        key: "tab:confirmclose",
        group: "advanced",
        label: "Confirm on Tab Close",
        control: "toggle",
    },
    {
        key: "tab:background",
        group: "advanced",
        label: "Tab Background",
        control: "text",
    },
    {
        key: "widget:showhelp",
        group: "advanced",
        label: "Show Widget Help",
        control: "toggle",
    },
    {
        key: "tsunami:scaffoldpath",
        group: "advanced",
        label: "Tsunami Scaffold Path",
        control: "text",
    },
    {
        key: "tsunami:sdkreplacepath",
        group: "advanced",
        label: "Tsunami SDK Replace Path",
        control: "text",
    },
    {
        key: "tsunami:sdkversion",
        group: "advanced",
        label: "Tsunami SDK Version",
        control: "text",
    },
    {
        key: "tsunami:gopath",
        group: "advanced",
        label: "Tsunami Go Path",
        control: "text",
    },
];

export const SETTINGS_META_BY_KEY: Record<string, SettingMeta> = Object.fromEntries(
    SETTINGS_META.map((entry) => [entry.key, entry])
);

// 未知/新增键的兜底：按前缀落分组，按值类型猜控件
export function inferSettingMeta(key: string, value: unknown): SettingMeta {
    const known = SETTINGS_META_BY_KEY[key];
    if (known != null) {
        return known;
    }
    const prefix = key.includes(":") ? key.slice(0, key.indexOf(":")) : "";
    const groupMap: Record<string, SettingsGroupId> = {
        term: "terminal",
        window: "window",
        app: "app",
        feature: "app",
        editor: "editor",
        markdown: "editor",
        preview: "editor",
        web: "web",
        ai: "ai",
        waveai: "ai",
        conn: "conn",
        autoupdate: "updates",
    };
    const group: SettingsGroupId = groupMap[prefix] ?? "advanced";
    let control: SettingControl = "text";
    if (typeof value === "boolean") {
        control = "toggle";
    } else if (typeof value === "number") {
        control = "number";
    } else if (value != null && typeof value === "object") {
        control = "json";
    }
    return {
        key,
        group,
        label: key,
        control,
    };
}

export const SETTINGS_GROUPS_BY_ID: Record<SettingsGroupId, SettingsGroup> = Object.fromEntries(
    SETTINGS_GROUPS.map((g) => [g.id, g])
) as Record<SettingsGroupId, SettingsGroup>;
