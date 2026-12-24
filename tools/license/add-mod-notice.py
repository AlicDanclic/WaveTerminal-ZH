#!/usr/bin/env python3
"""Apache-2.0 §4(b) helper (WaveTerminal-ZH fork).

Adds a prominent "modified" notice to source files that were changed relative to
the upstream base commit (default: 2c128dd4). JSON / Markdown / lock files cannot
carry comments and are skipped (see NOTICE for the fork-wide modification notice).

Usage:
    python3 tools/license/add-mod-notice.py [--base 2c128dd4] [--date YYYY-MM-DD] [--dry-run]

The script is idempotent: files already containing the notice marker are skipped.
"""
import argparse
import datetime
import os
import re
import subprocess
import sys

MARKER = "Modified by AlicDanclic for WaveTerminal-ZH"

COMMENT_STYLE = {
    ".ts": "//",
    ".tsx": "//",
    ".js": "//",
    ".jsx": "//",
    ".go": "//",
    ".scss": "//",
    ".css": "/*",
    ".py": "#",
    ".sh": "#",
}


def comment_line(path: str, text: str) -> str:
    ext = os.path.splitext(path)[1].lower()
    style = COMMENT_STYLE.get(ext, "//")
    if style == "/*":
        return f"/* {text} */"
    return f"{style} {text}"


def insert_notice(path: str, text: str) -> bool:
    src = open(path, encoding="utf-8").read()
    if MARKER in src:
        return False
    line = comment_line(path, text)
    lines = src.split("\n")
    # 1) after SPDX line (the normal project header)
    for i, l in enumerate(lines[:15]):
        if "SPDX-License-Identifier" in l:
            lines.insert(i + 1, line)
            break
    else:
        # 2) after shebang if present, else before first line
        idx = 0
        if lines and lines[0].startswith("#!"):
            idx = 1
        # skip leading blank lines
        while idx < len(lines) and lines[idx].strip() == "":
            idx += 1
        lines.insert(idx, line)
    open(path, "w", encoding="utf-8").write("\n".join(lines))
    return True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="2c128dd4", help="upstream base commit")
    ap.add_argument("--date", default=datetime.date.today().isoformat())
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    # diff base -> working tree so uncommitted edits to upstream files are covered too
    out = subprocess.check_output(["git", "diff", "--name-status", args.base, "--"], text=True)
    text = f"{MARKER} ({args.date})."
    changed, skipped = [], []
    for row in out.splitlines():
        parts = row.split("\t")
        if len(parts) < 2:
            continue
        status, path = parts[0], parts[-1]
        if status not in ("M", "R"):
            continue
        ext = os.path.splitext(path)[1].lower()
        if ext not in COMMENT_STYLE or not os.path.isfile(path):
            skipped.append(path)
            continue
        if args.dry_run:
            src = open(path, encoding="utf-8", errors="replace").read()
            if MARKER not in src:
                changed.append(path)
        elif insert_notice(path, text):
            changed.append(path)
        else:
            skipped.append(path)

    print(f"notice added to {len(changed)} files; skipped {len(skipped)}")
    for p in changed:
        print("  +", p)
    if skipped:
        print("skipped (non-source or already annotated):")
        for p in skipped:
            print("  -", p)
    return 0


if __name__ == "__main__":
    sys.exit(main())
