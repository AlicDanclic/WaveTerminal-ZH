# Wave Terminal 汉化（i18n）

本目录提供零依赖的界面多语言能力，当前内置 **简体中文（zh-CN）**。
英语为默认回退语言：词典里没有的条目会原样显示英文，不会出现空白或 `[missing]`。

## 设计：英文原文即 key

不在代码里维护 `t.abcd1234` 之类的符号 key，而是直接：

```tsx
import { t } from "@/i18n/i18n";

<button>{t("Close Block")}</button>
<ContextMenuItem label={t("Rename Tab")} />
t("Copied {count} files", { count: 3 }); // 支持 {name} 插值
```

- `frontend/i18n/zh-cn.ts` 只维护「英文原文 → 中文」映射，key 就是界面上的英文。
- 优点：调用处 diff 极小、可读性高；漏翻自动回退英文；翻译文件与代码一一对应。
- React 组件内需要语言切换后自动重渲染时用 `useT()`：

```tsx
import { useT } from "@/i18n/react";
const t = useT();
```

## 语言如何确定 / 如何切换

1. **自动检测**：渲染进程读 `navigator.language`，中文环境（zh-CN / zh-Hans / zh-TW …）自动显示中文；
   主进程在 `emain.ts` 启动时调用 `setLanguage(app.getLocale())`，让原生菜单跟随系统语言。
2. **手动切换**：右键标签栏 → `Language / 语言` → 简体中文 / English。
3. **代码 / 调试**：`setLanguage("zh-CN" | "en-US")`；偏好持久化在 `localStorage["wave:language"]`。

## 维护流程

```bash
# 1) 扫描前端/主进程里新出现的英文候选文案
python3 tools/i18n/extract.py          # 输出 tools/i18n/candidates.json

# 2) 在 frontend/i18n/zh-cn.ts 里补充译文（key 必须与英文原文完全一致）

# 3) 自动把已翻译的文案接上 t()（幂等，可重复执行）
python3 tools/i18n/apply.py

# 4) 处理 codemod 覆盖不到的位置（数组元素、模板字符串、新增 UI）
python3 tools/i18n/patches.py

# 5) 校验
npx tsc --noEmit        # 基线：frontend/preview 下有 17 个既有报错，其余应为 0
npx vitest run frontend/i18n
```

`tools/i18n/apply.py` 只包裹词典里**已存在**的字符串，因此覆盖范围完全由 `zh-cn.ts` 决定；
新增语言只需提供 `ja-jp.ts` 之类的词典并在 `i18n.ts` 的 `DICTIONARIES` 中注册。

## 当前覆盖情况

- 已接入 i18n 的文案：**351 条唯一文案 / 430 处调用点，覆盖 68 个文件**
- 已覆盖：应用外壳（标签栏、标签页右键菜单、块头菜单、连接状态）、底部小部件栏、启动器、
  每日提示、帮助页、各类对话框、设置/密钥面板、AI 面板、终端块设置、文件预览/进程查看器/网页视图、
  持久会话状态、Electron 原生菜单与系统确认框。
- 尚未覆盖（后续批次）：
  - `frontend/app/onboarding/onboarding-upgrade-v*.tsx` 各版本更新日志文案（约 90 条）
  - Go 后端下发的文案（`pkg/...` 中的 wsh 命令说明、终端错误提示等），需在 Go 侧接入同一套词典
  - `frontend/preview`、`frontend/builder` 下的开发/预览用 mock 文案（对最终用户不可见）

## 注意

- 词典 key 含 HTML 实体时（如 `"Settings &amp; Help"`）请同时补上解码后的形式（`"Settings & Help"`）。
- 不要在对话义敏感的位置（枚举值比较、配置键、RPC 字段）包裹 `t()`，只包裹**展示**位置。
