#!/usr/bin/env python3
# 汉化 codemod：把词典里已翻译的英文原文在调用处包一层 t()
# 处理三类位置：
#   1) 属性/字段值：label: "X" / label = "X" / title="X" / placeholder="X" / message="X" ...
#   2) 单行 JSX 文本节点：>Text<
#   3) 独占一行的 JSX 文本节点：>\n        Text\n    <
#   4) TS 变量赋值：titleText = "X"
# 词典中不存在的字符串不会被改动，因此覆盖率完全由 zh-cn.ts 决定。

import json
import os
import re

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
DICT_TS = os.path.join(ROOT, "frontend", "i18n", "zh-cn.ts")

SKIP_PARTS = (
    "frontend/i18n/",
    "frontend/preview/",
    "frontend/builder/",
    "node_modules/",
    ".test.",
    "__tests__",
)

PROPS = (
    "label", "title", "placeholder", "tooltip", "ariaLabel", "aria-label",
    "description", "desc", "subtitle", "message", "msg", "hint", "alt",
    "summary", "headerText", "detail",
)

VAR_NAMES = ("titleText", "title", "label", "message", "msg", "text", "placeholder", "tip")

IMPORT_LINE = 'import { t } from "@/i18n/i18n";'


def load_keys():
    src = open(DICT_TS, encoding="utf-8").read()
    keys = []
    for m in re.finditer(r'^\s*(?:"([^"]+)"|([A-Za-z_$][\w$]*))\s*:\s*"', src, re.M):
        keys.append(m.group(1) or m.group(2))
    # 长的优先，避免短 key 抢匹配
    return sorted(set(keys), key=len, reverse=True)


def has_import(src: str) -> bool:
    return re.search(r'from\s+["\']@/i18n/i18n["\']', src) is not None


def insert_import(src: str) -> str:
    lines = src.split("\n")
    idx = -1
    for i, line in enumerate(lines[:160]):
        s = line.strip()
        if s.startswith("import ") and re.search(r'["\'][^"\']+["\']\s*;', s):
            idx = i
        elif idx >= 0 and s.startswith("} from "):
            idx = i
    if idx < 0:
        return IMPORT_LINE + "\n" + src
    lines.insert(idx + 1, IMPORT_LINE)
    return "\n".join(lines)


def build_patterns(keys):
    prop_alt = "|".join(re.escape(p) for p in PROPS)
    var_alt = "|".join(re.escape(p) for p in VAR_NAMES)
    pats = []
    for k in keys:
        esc = re.escape(k)
        pats.append((
            k,
            re.compile(r'(\b(?:' + prop_alt + r')\s*:\s*)"' + esc + r'"'),
            re.compile(r'(\b(?:' + prop_alt + r')\s*=\s*)"' + esc + r'"'),
            re.compile(r'((?:^|\s)(?:' + var_alt + r')\s*=\s*)"' + esc + r'"'),
            re.compile(r'(?<=>)([ \t\n]*?)' + esc + r'([ \t\n]*?)(?=<)'),
        ))
    return pats


def codemod(src: str, pats) -> tuple[str, int]:
    changed = 0
    if not pats:
        return src, 0

    # 1) 属性与字段（逐行：含 '<' 的行按 JSX 属性包裹，否按 TS 赋值包裹）
    lines = src.split("\n")
    for idx, line in enumerate(lines):
        if '"' not in line:
            continue
        # 独立一行且以引号结尾的，是 JSX 属性（title="X"）；否则是 TS 赋值（title = "X",）
        has_jsx = "<" in line or line.rstrip().endswith('"')
        for k, pat_obj, pat_jsx, pat_var, _ in pats:
            needle = '"' + k + '"'
            if needle not in line:
                continue
            new, n = pat_obj.subn(lambda m, kk=k: f'{m.group(1)}t("{kk}")', line)
            if n:
                line, changed = new, changed + n
            if has_jsx:
                new, n = pat_jsx.subn(lambda m, kk=k: f'{m.group(1)}{{t("{kk}")}}', line)
            else:
                new, n = pat_var.subn(lambda m, kk=k: f'{m.group(1)}t("{kk}")', line)
            if n:
                line, changed = new, changed + n
        lines[idx] = line
    src = "\n".join(lines)

    # 2) JSX 文本节点（保留空白/换行/缩进）
    for k, _, _, _, pat_text in pats:
        if not re.search(r'[^\w]' + re.escape(k) + r'[^\w]', src):
            continue
        if any(c in k for c in "<>{}|"):
            continue

        def repl(mm, kk=k):
            nonlocal changed
            changed += 1
            return mm.group(1) + '{t("' + kk.replace('"', '\\"') + '")}' + mm.group(2)

        src, n = pat_text.subn(repl, src)

    return src, changed


def main():
    keys = load_keys()
    pats = build_patterns(keys)
    print(f"字典条目: {len(keys)}")
    targets = []
    for base in ("frontend", "emain"):
        for root, _, files in os.walk(os.path.join(ROOT, base)):
            for f in files:
                if not f.endswith((".ts", ".tsx")):
                    continue
                p = os.path.join(root, f)
                rel = os.path.relpath(p, ROOT)
                if any(s in rel for s in SKIP_PARTS):
                    continue
                targets.append(p)
    total_files, total_changes = 0, 0
    for p in targets:
        src = open(p, encoding="utf-8").read()
        new, n = codemod(src, pats)
        if n == 0 or new == src:
            continue
        if not has_import(new):
            new = insert_import(new)
        open(p, "w", encoding="utf-8").write(new)
        total_files += 1
        total_changes += n
        print(f"  {os.path.relpath(p, ROOT)}: {n}")
    print(f"\n改动文件 {total_files} 个，替换 {total_changes} 处")


if __name__ == "__main__":
    main()
