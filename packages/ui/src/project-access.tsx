import { useState, useRef, useLayoutEffect, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { ProjectAccess } from "@yomni/contracts/agent-tools";
import {
  ArrowRight,
  Check,
  Eye,
  FolderOpen,
  Lock,
  ShieldCheck,
} from "./icons.js";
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
      summary: t(
        "自动批准只读操作，修改前按规则确认",
        "Allow reads, ask before changes unless authorized",
      ),
      detail: t(
        "Yomni 自动批准只读操作，修改前确认，已记住的规则除外。",
        "Yomni allows read-only tools and asks before changes unless a saved rule applies.",
      ),
    },
    {
      id: "edit",
      icon: FolderOpen,
      title: t("项目内编辑", "Edit project files"),
      summary: t(
        "允许编辑项目文件、搜索和读取公开网页",
        "Edit project files and read the public web",
      ),
      detail: t(
        "自动编辑项目内的普通文件、搜索和读取公开网页。其他操作按规则确认。",
        "Edit project files and read the public web. Other actions follow approval rules.",
      ),
    },
    {
      id: "full",
      icon: Lock,
      title: t("完全访问", "Full access"),
      summary: t(
        "允许执行命令和联网，仍受引擎及插件权限限制",
        "Allow commands and network within engine and plugin limits",
      ),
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
  embedded = false,
}: {
  value: ProjectAccess;
  disabled?: boolean;
  onChange(value: ProjectAccess): void;
  compact?: boolean;
  embedded?: boolean;
}) {
  const t = useLabel(),
    options = useProjectAccessOptions();
  const [confirm, setConfirm] = useState(false);
  const title = t("项目权限", "Project permissions");
  return (
    <div className="yomni-project-access" data-compact={compact}>
      {!embedded && (
        <div className="yomni-decision-heading">
          <ShieldCheck size={15} />
          <strong>{title}</strong>
          {!compact && (
            <span className="yomni-decision-wave">
              <Tide duotone live />
            </span>
          )}
        </div>
      )}
      <div role="group" aria-label={title}>
        {options.map(({ id, icon: Icon, title, detail }) => (
          <button
            type="button"
            disabled={disabled}
            key={id}
            aria-pressed={value === id}
            onClick={() =>
              !embedded && id === "full" && value !== "full"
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

/** Regular conversations provide a slot next to the composer. Detached
 * workbenches without a slot retain the modal and its focus containment. */
export function ProjectAccessPanel({
  trigger,
  project,
  value,
  disabled,
  onChange,
  onCancel,
  onSave,
  cancelLabel,
  error,
}: {
  trigger: RefObject<HTMLButtonElement | null>;
  project: string;
  value: ProjectAccess;
  disabled: boolean;
  onChange(value: ProjectAccess): void;
  onCancel(): void;
  onSave(): void;
  cancelLabel: string;
  error?: string | undefined;
}) {
  const t = useLabel();
  const [confirm, setConfirm] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const area = trigger.current
    ?.closest(".composer-with-accessory")
    ?.querySelector<HTMLElement>(":scope > [data-project-access]");
  const previous = useRef(value);
  const back = () => {
    if (!disabled) {
      if (confirm) {
        setConfirm(false);
        onChange(previous.current);
      } else onCancel();
    }
  };
  const title = confirm
    ? t("确认开启完全访问？", "Enable full access?")
    : t(
        "允许 Yomni 在这个项目中做什么？",
        "What can Yomni do in this project?",
      );
  useLayoutEffect(() => {
    const owner = trigger.current;
    const focus = panel.current?.querySelector<HTMLElement>(
      confirm ? "footer button" : "[aria-pressed=true]",
    );
    focus?.focus({ preventScroll: true });
    return () => {
      if (owner?.isConnected) owner.focus({ preventScroll: true });
    };
  }, [trigger, confirm]);
  const content = (
    <div
      ref={panel}
      className="yomni-decision project-access-dialog"
      role="region"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          event.preventDefault();
          back();
        }
      }}
    >
      <div className="yomni-decision-heading">
        <ShieldCheck size={17} />
        <strong>{t("项目权限", "Project permissions")}</strong>
        {project && <span className="yomni-decision-context">{project}</span>}
        <span className="yomni-decision-wave">
          <Tide duotone live />
        </span>
      </div>
      <div className="yomni-decision-scroll">
        <h3>{title}</h3>
        {confirm ? (
          <p>
            {t(
              "工具可直接执行命令、访问网络并修改已获授权的项目外文件。仅在你信任项目内容时开启。",
              "Tools can run commands, use the network and modify authorized files outside this project. Enable only for trusted projects.",
            )}
          </p>
        ) : (
          <ProjectAccessPicker
            embedded
            value={value}
            disabled={disabled}
            onChange={(next) => {
              if (next === "full" && value !== "full") previous.current = value;
              onChange(next);
            }}
          />
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <footer>
        <Button variant="quiet" disabled={disabled} onClick={back}>
          {confirm ? t("返回", "Back") : cancelLabel}
        </Button>
        <span style={{ flex: 1 }} />
        <Button
          variant="primary"
          disabled={disabled}
          onClick={() =>
            value === "full" && !confirm ? setConfirm(true) : onSave()
          }
        >
          {confirm
            ? t("确认完全访问", "Confirm full access")
            : t("确认并继续", "Confirm and continue")}
          <ArrowRight size={13} />
        </Button>
      </footer>
    </div>
  );
  if (area) return createPortal(content, area);
  return (
    <Dialog
      open
      title={t("项目权限", "Project permissions")}
      size="form"
      onOpenChange={(open) => {
        if (!open) back();
      }}
    >
      <div className="yomni-decision-mount">{content}</div>
    </Dialog>
  );
}
