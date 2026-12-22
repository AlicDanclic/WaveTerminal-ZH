#!/usr/bin/env python3
# 手工补丁：codemod 覆盖不到的位置（数组元素、模板字符串、新增 UI）
# 幂等：已打过补丁的片段会被跳过

def patch(path, pairs):
    s = open(path, encoding="utf-8").read()
    for a, b in pairs:
        if a not in s:
            continue
        s = s.replace(a, b, 1)
    open(path, "w", encoding="utf-8").write(s)
    print("patched", path)


LANG_MENU = '''    return [
        { label: t("Tab Bar Position"), type: "submenu", submenu: tabBarSubmenu },
        buildLanguageMenu(),
    ];
}

// 界面语言切换（右键标签栏即可切换，无需后端配置）
export function buildLanguageMenu(): ContextMenuItem {
    const current = getLanguage();
    return {
        label: t("Language"),
        type: "submenu",
        submenu: [
            {
                label: "简体中文",
                type: "checkbox",
                checked: current === "zh-CN",
                click: () => setLanguage("zh-CN"),
            },
            {
                label: "English",
                type: "checkbox",
                checked: current === "en-US",
                click: () => setLanguage("en-US"),
            },
        ],
    };'''


def main():
    # 1) 标签栏右键菜单：语言子菜单
    patch("frontend/app/tab/tabcontextmenu.ts", [
        (
            'import { getOrefMetaKeyAtom, globalStore, recordTEvent } from "@/app/store/global";',
            'import { getOrefMetaKeyAtom, globalStore, recordTEvent } from "@/app/store/global";\n'
            'import { getLanguage, setLanguage } from "@/i18n/i18n";',
        ),
        (
            '    return [{ label: t("Tab Bar Position"), type: "submenu", submenu: tabBarSubmenu }];',
            LANG_MENU,
        ),
    ])

    # 2) emain：主进程语言初始化 + 退出确认按钮
    patch("emain/emain.ts", [
        (
            'import { RpcApi } from "@/app/store/wshclientapi";',
            'import { RpcApi } from "@/app/store/wshclientapi";\n'
            'import { setLanguage } from "@/i18n/i18n";',
        ),
        (
            "    const startTs = Date.now();",
            "    const startTs = Date.now();\n"
            "    // 主进程语言初始化：原生菜单/系统对话框跟随系统语言（中文系统自动汉化）\n"
            "    setLanguage(electronApp.getLocale(), false);",
        ),
        ('buttons: ["Cancel", "Quit"],', 'buttons: [t("Cancel"), t("Quit")],'),
    ])

    # 3) 关闭标签确认按钮
    patch("emain/emain-window.ts", [
        ('buttons: ["Cancel", "Close Tab"],', 'buttons: [t("Cancel"), t("Close Tab")],'),
    ])

    # 4) 更新对话框按钮
    patch("emain/updater.ts", [
        ('buttons: ["Restart", "Later"],', 'buttons: [t("Restart"), t("Later")],'),
    ])

    # 5) ARM64 性能提示（模板字符串 + 按钮）
    patch("emain/emain-platform.ts", [
        ('buttons: ["Dismiss", "Learn More"],', 'buttons: [t("Dismiss"), t("Learn More")],'),
        ("message: `Wave is running in ARM64 translation mode", "message: t(`Wave is running in ARM64 translation mode"),
        ("for optimal performance.`,", "for optimal performance.`),"),
    ])


if __name__ == "__main__":
    main()
