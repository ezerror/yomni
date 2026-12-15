import { MenuSurface } from "@yomni/ui/menu";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  Check,
  ChevronDown,
  Hand,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from "@yomni/ui/icons";
import { useEffect, useRef, useState } from "react";
import type { ApprovalMode } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { useApprovalMode } from "./useApprovalMode";
import { FullAccessConfirmation } from "./FullAccessConfirmation";
import "./approval-mode.css";

import {
  useApplicationServices,
  observeServiceEvents,
} from "@yomni/plugin-sdk/application-clients";
import type { ProjectAccess } from "@yomni/contracts/agent-tools";
import { ProjectAccessPicker, useProjectAccessOptions } from "@yomni/ui";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Button } from "@yomni/ui/primitives";

export function ApprovalModeMenu({
  launchApprovalMode,
  projectId,
  running,
}: {
  launchApprovalMode?: ApprovalMode;
  projectId?: string;
  running?: boolean;
}) {
  if (projectId && !launchApprovalMode)
    return (
      <ProjectMenu key={projectId} projectId={projectId} running={!!running} />
    );
  return (
    <DefaultMenu {...(launchApprovalMode ? { launchApprovalMode } : {})} />
  );
}

const dismissed = new Set<string>();
function ProjectMenu({
  projectId,
  running,
}: {
  projectId: string;
  running: boolean;
}) {
  const { tools } = useApplicationServices();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const options = useProjectAccessOptions();
  const [value, setValue] = useState<ProjectAccess>("edit");
  const [access, setAccess] = useState<ProjectAccess>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [fallback, setFallback] = useState<ApprovalMode>("ask");
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true,
      revision = 0;
    const read = async () => {
      const ticket = ++revision;
      try {
        const snapshot = await tools.projectApprovals(projectId);
        if (!live || ticket !== revision) return;
        setAccess(snapshot.projectAccess);
        if (snapshot.projectAccess) dismissed.add(projectId);
        setFallback(snapshot.mode);
        setReady(true);
      } catch {
        if (live && ticket === revision) setFailed(true);
      }
    };
    const stop = observeServiceEvents(
      (signal) => tools.withScope({ signal }).changes(),
      () => void read(),
    );
    void read();
    return () => {
      live = false;
      stop();
    };
  }, [projectId, tools]);
  useEffect(() => {
    if (!ready || access || running || dismissed.has(projectId)) return;
    const el = trigger.current;
    if (!el) return;
    const observer = new IntersectionObserver((entries) => {
      if (
        entries.some((e) => e.isIntersecting) &&
        !dismissed.has(projectId) &&
        !document.querySelector(".project-create-dialog")
      ) {
        dismissed.add(projectId);
        setOpen(true);
        observer.disconnect();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ready, access, running, projectId]);
  const current = options.find((o) => o.id === access);
  const Icon = current?.icon ?? ShieldCheck;
  const save = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await tools.setProjectAccess(projectId, value);
      setAccess(value);
      setOpen(false);
      dismissed.add(projectId);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const label =
    current?.title ??
    (fallback === "full"
      ? zh
        ? "完全访问"
        : "Full access"
      : fallback === "smart"
        ? zh
          ? "帮我批准"
          : "Approve low-risk"
        : zh
          ? "请求批准"
          : "Ask approval");
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="approval-mode-readonly approval-project-trigger"
        onClick={() => {
          setValue(access ?? "edit");
          setOpen(true);
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Icon size={14} />
        <span>{label}</span>
        <ChevronDown size={13} />
      </button>
      {open && (
        <Dialog
          open
          size="form"
          icon={<ShieldCheck size={17} />}
          className="yomni-dialog-studio project-access-dialog"
          title={
            zh
              ? "允许 Yomni 在这个项目中做什么？"
              : "What can Yomni do in this project?"
          }
          onOpenChange={(next) => {
            if (!busy) setOpen(next);
          }}
          footer={
            <>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                {access
                  ? zh
                    ? "取消"
                    : "Cancel"
                  : zh
                    ? "本次沿用默认 · " + label
                    : "Use default · " + label}
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => void save()}
              >
                {zh ? "确认并继续" : "Confirm and continue"}
              </Button>
            </>
          }
        >
          <ProjectAccessPicker
            disabled={busy}
            value={value}
            onChange={setValue}
          />
          {failed && (
            <DialogNotice tone="error">
              {zh
                ? "无法保存项目权限，请检查工具插件后重试。"
                : "Check the tools plugin and try saving again."}
            </DialogNotice>
          )}
        </Dialog>
      )}
    </>
  );
}
function DefaultMenu({
  launchApprovalMode,
}: {
  launchApprovalMode?: ApprovalMode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: Event) => {
      if (menu.current?.open && !menu.current.contains(event.target as Node))
        menu.current.open = false;
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("focusin", closeOutside, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("focusin", closeOutside, true);
    };
  }, []);
  const { i18n } = useTranslation();
  const {
    mode: globalMode,
    ready,
    busy,
    error,
    update,
    confirmFull,
    cancelFull,
    approveFull,
  } = useApprovalMode();
  const zh = i18n.language.startsWith("zh");
  const options: {
    value: ApprovalMode;
    title: string;
    description: string;
    icon: typeof Hand;
  }[] = [
    {
      value: "ask",
      title: zh ? "请求批准" : "Ask approval",
      description: zh
        ? "未记住的工具操作均需确认"
        : "Ask before tool actions without a saved rule",
      icon: Hand,
    },
    {
      value: "smart",
      title: zh ? "帮我批准" : "Approve low-risk",
      description: zh
        ? "自动批准只读操作与已记住的规则"
        : "Allow read-only tools and saved rules",
      icon: ShieldCheck,
    },
    {
      value: "full",
      title: zh ? "完全访问权限" : "Full access",
      description: zh
        ? "不逐次询问，可访问互联网和电脑上的文件"
        : "No per-action prompts; can access network and computer files",
      icon: ShieldAlert,
    },
  ];
  if (!launchApprovalMode && !ready)
    return error ? <small role="alert">{error}</small> : null;
  const mode = launchApprovalMode ?? globalMode;
  const active = options.find((item) => item.value === mode)!;
  const ActiveIcon = active.icon;
  if (launchApprovalMode) {
    const description = zh
      ? "此对话沿用启动智能体时的权限设置"
      : "This conversation uses the agent’s permissions at launch.";
    return (
      <Tooltip content={description}>
        <button
          type="button"
          aria-disabled="true"
          aria-label={active.title}
          className="approval-mode-readonly"
          data-mode={mode}
        >
          <ActiveIcon size={14} />
          <span>{active.title}</span>
          <Lock size={12} aria-hidden="true" />
        </button>
      </Tooltip>
    );
  }
  return (
    <>
      <details
        ref={menu}
        className="approval-mode-menu"
        data-mode={mode}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }
        }}
      >
        <Tooltip content={active.title}>
          <summary role="button" aria-label={active.title}>
            <ActiveIcon size={14} />
            <span>{active.title}</span>
            <ChevronDown size={13} />
          </summary>
        </Tooltip>
        <MenuSurface className="approval-mode-popover">
          <p>{zh ? "操作权限" : "Action permissions"}</p>
          {options.map((item) => {
            const Icon = item.icon;
            return (
              <button
                type="button"
                key={item.value}
                data-mode={item.value}
                disabled={busy}
                aria-pressed={item.value === mode}
                className={item.value === mode ? "selected" : ""}
                onClick={(event) => {
                  void update(item.value);
                  event.currentTarget.closest("details")!.open = false;
                }}
              >
                <Icon size={16} />
                <span>
                  <strong>{item.title}</strong>
                  <small>{item.description}</small>
                </span>
                <span className="approval-mode-check" aria-hidden="true">
                  {item.value === mode && <Check size={14} />}
                </span>
              </button>
            );
          })}
          {error && <small role="alert">{error}</small>}
        </MenuSurface>
      </details>
      <FullAccessConfirmation
        open={confirmFull}
        busy={busy}
        error={error}
        onCancel={cancelFull}
        onConfirm={() => void approveFull()}
      />
    </>
  );
}

export default ApprovalModeMenu;
