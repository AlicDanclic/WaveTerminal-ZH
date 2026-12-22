// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import * as React from "react";
import { getLanguage, onLanguageChange, t, TranslateVars, WaveLanguage } from "./i18n";

// React 绑定：语言切换后自动重新渲染，无需刷新页面
// 不依赖 jotai，避免与 App 的 Provider/Store 绑定产生耦合

export function useLanguage(): WaveLanguage {
    const [lang, setLang] = React.useState<WaveLanguage>(getLanguage());
    React.useEffect(() => onLanguageChange(() => setLang(getLanguage())), []);
    return lang;
}

// 返回稳定的 t 函数引用（语言变化时更新）
export function useT(): (message: string, vars?: TranslateVars) => string {
    const [, forceUpdate] = React.useState(0);
    React.useEffect(() => onLanguageChange(() => forceUpdate((n) => n + 1)), []);
    return t;
}

// 便捷组件：<Trans>Settings</Trans>
export function Trans({ children }: { children: string }): React.ReactElement {
    const translate = useT();
    return <>{translate(children)}</>;
}
