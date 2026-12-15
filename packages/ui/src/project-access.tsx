import { useState } from "react";
import type { ProjectAccess } from "@yomni/contracts/agent-tools";
import { Check, Eye, FolderOpen, ShieldAlert, ShieldCheck } from "./icons.js";
import { Button } from "./primitives.js";
import { Dialog } from "./dialog.js";
import { useLabel } from "./provider.js";
import { Tide } from "./workspace-motion.js";

export function useProjectAccessOptions() {
  const t = useLabel();
  return [
    {
      id: "review",
      icon: Eye,
      title: t("只读分析", "Review changes"),
      detail: t(
        "Yomni 自动批准只读操作，修改前确认，已记住的规则除外。",
        "Yomni allows read-only tools and asks before changes unless a saved rule applies.",
      ),
    },
    {
      id: "edit",
      icon: FolderOpen,
      title: t("项目内编辑", "Edit project files"),
      detail: t(
        "自动编辑项目内的普通文件。其他写入、命令和联网按规则确认。",
        "Edit ordinary project files. Review other writes, commands and network requests.",
      ),
    },
    {
      id: "full",
      icon: ShieldAlert,
      title: t("完全访问", "Full access"),
      detail: t(
        "自动批准普通工具调用，包括命令和联网。仍受执行引擎和插件权限限制。",
        "Approve routine tools, commands and network access within engine and plugin limits.",
      ),
    },
  ] as const;
}

export function ProjectAccessPicker({
  value,
  disabled,
  onChange,
  compact = false,
}: {
  value: ProjectAccess;
  disabled?: boolean;
  onChange(value: ProjectAccess): void;
  compact?: boolean;
}) {
  const t = useLabel(),
    options = useProjectAccessOptions();
  const [confirm, setConfirm] = useState(false);
  const title = t("项目权限", "Project permissions");
  return (
    <div className="yomni-project-access" data-compact={compact}>
      <div className="yomni-decision-heading">
        <ShieldCheck size={15} />
        <strong>{title}</strong>
        {!compact && (
          <span className="yomni-decision-wave">
            <Tide live />
          </span>
        )}
      </div>
      <div role="group" aria-label={title}>
        {options.map(({ id, icon: Icon, title, detail }) => (
          <button
            type="button"
            disabled={disabled}
            key={id}
            aria-pressed={value === id}
            onClick={() =>
              id === "full" && value !== "full"
                ? setConfirm(true)
                : onChange(id)
            }
          >
            <Icon size={15} />
            <span>
              <strong>{title}</strong>
              {!compact && <small>{detail}</small>}
            </span>
            {!compact && value === id && <Check size={14} />}
          </button>
        ))}
      </div>
      {compact && <small>{options.find((o) => o.id === value)?.detail}</small>}
      {confirm && (
        <Dialog
          open
          size="form"
          title={t("确认开启完全访问？", "Enable full access?")}
          onOpenChange={setConfirm}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirm(false)}>
                {t("返回", "Back")}
              </Button>
              <Button
                disabled={disabled}
                onClick={() => {
                  setConfirm(false);
                  onChange("full");
                }}
              >
                {t("确认完全访问", "Confirm full access")}
              </Button>
            </>
          }
        >
          <p>
            {t(
              "工具可直接执行命令、访问网络并修改已获授权的项目外文件。仅在你信任项目内容时开启。",
              "Tools can run commands, use the network and modify authorized files outside this project. Enable only for trusted projects.",
            )}
          </p>
        </Dialog>
      )}
    </div>
  );
}
