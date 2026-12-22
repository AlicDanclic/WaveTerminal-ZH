#!/usr/bin/env python3
# Wave Terminal 汉化辅助：扫描前端/主进程中的候选 UI 文案（英文原文）
# 输出 tools/i18n/candidates.json: { "英文原文": ["file:line", ...] }

import json, os, re, sys
from collections import defaultdict

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")

PROP_RE = re.compile(
    r'\b(label|title|placeholder|tooltip|ariaLabel|aria-label|description|desc|'
    r'subtitle|headerText|message|msg|text|children|hint|summary|alt)\b'
    r'\s*[:=]\s*["\']([^"\'\\]{2,120})["\']'
)
JSX_TEXT_RE = re.compile(r'>\s*([^<>{}\n]{2,120}?)\s*<')
CONTEXT_MENU_LABEL_RE = re.compile(r'label:\s*"([^"\\]{2,120})"')
STRING_LIT_RE = re.compile(r'(?<![\w.])"([A-Z][^"\\\n]{2,120})"')

TEXT_OK = re.compile(r'^[A-Za-z0-9 .,:;!?\'"()\[\]{}/\\|+\-*=&%$#@~^<>_—–…·°¤]*$')


def is_ui_text(s: str) -> bool:
    s = s.strip()
    if len(s) < 2 or len(s) > 120:
        return False
    if not TEXT_OK.match(s):
        return False
    if not re.search(r'[A-Za-z]{2,}', s):
        return False
    if re.match(r'^(https?:|www\.|/|\\)', s):
        return False
    if s in ("utf-8", "UTF-8", "none", "null", "undefined", "true", "false"):
        return False
    # 至少两个字母构成的词，或以字母开头
    if len(re.sub(r'[^A-Za-z]', '', s)) < 3:
        return False
    return True


def scan(path: str):
    out = []
    try:
        src = open(path, encoding="utf-8").read()
    except Exception:
        return out
    lines = src.split("\n")
    for i, line in enumerate(lines, 1):
        stripped = line.strip()
        if stripped.startswith("//") or stripped.startswith("*") or stripped.startswith("/*"):
            continue
        for m in PROP_RE.finditer(line):
            cand = m.group(2)
            if is_ui_text(cand):
                out.append((cand.strip(), f"{path}:{i}"))
        for m in CONTEXT_MENU_LABEL_RE.finditer(line):
            cand = m.group(1)
            if is_ui_text(cand):
                out.append((cand.strip(), f"{path}:{i}"))
        for m in JSX_TEXT_RE.finditer(line):
            cand = m.group(1).strip()
            if is_ui_text(cand) and re.match(r'^[A-Za-z]', cand):
                out.append((cand, f"{path}:{i}"))
    return out


def main():
    cands = defaultdict(list)
    for dirpath in ("frontend", "emain"):
        base = os.path.join(ROOT, dirpath)
        for root, dirs, files in os.walk(base):
            for f in files:
                if not f.endswith((".tsx", ".ts")):
                    continue
                p = os.path.join(root, f)
                rel = os.path.relpath(p, ROOT)
                for text, loc in scan(rel):
                    cands[text].append(loc)
    data = {k: sorted(v) for k, v in sorted(cands.items(), key=lambda kv: -len(kv[1]))}
    outp = os.path.join(os.path.dirname(os.path.abspath(__file__)), "candidates.json")
    with open(outp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    print(f"{len(data)} unique strings -> {outp}")


if __name__ == "__main__":
    main()
