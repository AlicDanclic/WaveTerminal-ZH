// Copyright 2026, AlicDanclic
// SPDX-License-Identifier: Apache-2.0

import { Modal } from "@/app/modals/modal";
import { modalsModel } from "@/app/store/modalmodel";
import { t } from "@/i18n/i18n";
import clsx from "clsx";
import * as React from "react";

export type PermissionsModalProps = {
    names: string[];
    initialMode: number;
    onApply: (mode: number) => void | Promise<void>;
};

export function modeFromModeStr(modeStr: string | undefined, isDir: boolean | undefined): number {
    const perms = modeStr?.match(/[rwx-]{9}/)?.[0];
    if (!perms) {
        return isDir ? 0o755 : 0o644;
    }
    let mode = 0;
    const bits = [0o400, 0o200, 0o100, 0o040, 0o020, 0o010, 0o004, 0o002, 0o001];
    for (let i = 0; i < 9; i++) {
        if (perms[i] !== "-") {
            mode |= bits[i];
        }
    }
    return mode;
}

const PermissionRow = ({
    label,
    baseBit,
    mode,
    onToggle,
}: {
    label: string;
    baseBit: number;
    mode: number;
    onToggle: (bit: number) => void;
}): React.ReactElement => {
    const cols: { label: string; bit: number }[] = [
        { label: t("Read"), bit: baseBit * 4 },
        { label: t("Write"), bit: baseBit * 2 },
        { label: t("Execute"), bit: baseBit },
    ];
    return (
        <div className="flex items-center gap-2">
            <span className="w-16 shrink-0 text-[12px]">{label}</span>
            {cols.map((c) => {
                const checked = (mode & c.bit) !== 0;
                return (
                    <button
                        key={c.bit}
                        type="button"
                        className={clsx("min-w-14 rounded px-2 py-1 text-[12px] cursor-pointer", {
                            "bg-accent text-black": checked,
                        })}
                        style={{
                            border: "1px solid var(--border-color)",
                            color: checked ? undefined : "var(--secondary-text-color)",
                        }}
                        onClick={() => onToggle(c.bit)}
                    >
                        {c.label}
                    </button>
                );
            })}
        </div>
    );
};

const PermissionsModal = ({ names, initialMode, onApply }: PermissionsModalProps) => {
    const [mode, setMode] = React.useState<number>((initialMode ?? 0o644) & 0o777);
    const [busy, setBusy] = React.useState(false);
    const preview = names?.slice(0, 5).join(", ") ?? "";

    const toggle = (bit: number) => {
        setMode((m) => m ^ bit);
    };

    const handleApply = async () => {
        setBusy(true);
        try {
            await onApply(mode);
            modalsModel.popModal();
        } catch (e) {
            console.error("chmod failed", e);
            setBusy(false);
        }
    };

    return (
        <Modal
            className="permissions-modal"
            okLabel={t("Apply")}
            cancelLabel={t("Cancel")}
            onOk={handleApply}
            onCancel={() => modalsModel.popModal()}
            onClose={() => modalsModel.popModal()}
            okDisabled={busy}
        >
            <div className="flex min-w-[360px] flex-col gap-3 p-2">
                <div className="text-[13px]" style={{ color: "var(--main-text-color)" }}>
                    {t("Permissions")}
                </div>
                <div className="text-[11px]" style={{ color: "var(--secondary-text-color)" }}>
                    {names?.length > 1 ? `${names.length}: ${preview}${names.length > 5 ? "…" : ""}` : preview}
                </div>
                <div className="flex flex-col gap-2">
                    <PermissionRow label={t("Owner")} baseBit={0o100} mode={mode} onToggle={toggle} />
                    <PermissionRow label={t("Group")} baseBit={0o010} mode={mode} onToggle={toggle} />
                    <PermissionRow label={t("Other")} baseBit={0o001} mode={mode} onToggle={toggle} />
                </div>
                <div className="text-[11px] tabular-nums" style={{ color: "var(--secondary-text-color)" }}>
                    {t("Octal Mode")}: {mode.toString(8).padStart(3, "0")}
                </div>
            </div>
        </Modal>
    );
};

PermissionsModal.displayName = "PermissionsModal";

export { PermissionsModal };
