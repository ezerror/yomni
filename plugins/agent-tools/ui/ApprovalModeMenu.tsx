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
import { useEffect, useRef } from "react";
import type { ApprovalMode } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { useApprovalMode } from "./useApprovalMode";
import { FullAccessConfirmation } from "./FullAccessConfirmation";
import "./approval-mode.css";

export function ApprovalModeMenu({ launchApprovalMode }: { launchApprovalMode?: ApprovalMode }) {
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
        ? "编辑外部文件和使用互联网时始终询问"
        : "Ask before file changes and internet access",
      icon: Hand,
    },
    {
      value: "smart",
      title: zh ? "帮我批准" : "Approve low-risk",
      description: zh
        ? "只对检测到的风险操作请求批准"
        : "Ask only for detected risky actions",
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
  if (!launchApprovalMode && !ready) return error ? <small role="alert">{error}</small> : null;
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
