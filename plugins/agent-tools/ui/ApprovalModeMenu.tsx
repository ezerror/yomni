import type { ApprovalMode } from "@yomni/contracts";
import type { ProjectAccess } from "@yomni/contracts/agent-tools";
import {
  observeServiceEvents,
  useApplicationServices,
} from "@yomni/plugin-sdk/application-clients";
import {
  Button,
  MenuItems,
  MenuPanel,
  PopoverMorph,
  useProjectAccessOptions,
} from "@yomni/ui";
import {
  ChevronDown,
  Hand,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from "@yomni/ui/icons";
import { Tooltip } from "@yomni/ui/tooltip";
import { usePagePreparation } from "@yomni/ui-runtime";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FullAccessConfirmation } from "./FullAccessConfirmation";
import { useApprovalMode } from "./useApprovalMode";
import "./approval-mode.css";

export function ApprovalModeMenu({
  launchApprovalMode,
  projectId,
  running,
}: {
  launchApprovalMode?: ApprovalMode;
  projectId?: string;
  running?: boolean;
}) {
  if (launchApprovalMode) return <LaunchMode mode={launchApprovalMode} />;
  if (projectId)
    return (
      <ProjectMenu key={projectId} projectId={projectId} running={!!running} />
    );
  return <DefaultMenu />;
}

function useDefaultOptions() {
  const zh = useTranslation().i18n.language.startsWith("zh");
  return [
    {
      id: "ask",
      title: zh ? "请求批准" : "Ask approval",
      icon: Hand,
      detail: zh
        ? "未记住的工具操作需要确认"
        : "Ask before actions without a saved rule",
    },
    {
      id: "smart",
      title: zh ? "帮我批准" : "Approve low-risk",
      icon: ShieldCheck,
      detail: zh
        ? "允许只读操作和已记住的规则，办公时也允许更新待办和处理本轮新文件"
        : "Allow reads and saved rules, plus task updates and new files in office runs",
    },
    {
      id: "full",
      title: zh ? "完全访问" : "Full access",
      icon: ShieldAlert,
      detail: zh
        ? "允许联网和访问电脑文件，不逐次询问"
        : "Allow network and file access without asking",
    },
  ] as const;
}

type Option<T extends string> = {
  id: T;
  title: string;
  detail: string;
  icon: typeof Hand;
};

function PermissionMenu<T extends string>({
  active,
  options,
  heading,
  project,
  busy,
  error,
  onSelect,
  running,
}: {
  active: Option<string>;
  options: readonly Option<T>[];
  heading: string;
  project?: boolean;
  busy: boolean;
  error: string;
  onSelect(value: T): Promise<boolean | void>;
  running?: boolean;
}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<T | null>(null);
  const Icon = active.icon;
  const close = () => {
    setOpen(false);
    setConfirm(null);
  };
  useEffect(() => {
    if (running) close();
  }, [running]);
  const select = async (next: T) => {
    if (busy) return;
    if (project && next === "full" && active.id !== next && !confirm) {
      setConfirm(next);
      return;
    }
    if (active.id !== next && (await onSelect(next)) === false) return;
    close();
    trigger.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <Tooltip content={active.title}>
        <button
          type="button"
          ref={trigger}
          className={
            project
              ? "approval-mode-trigger approval-project-trigger"
              : "approval-mode-trigger"
          }
          data-mode={active.id}
          aria-label={active.title}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={busy}
          onClick={() => (open ? close() : setOpen(true))}
        >
          <Icon size={14} />
          <span>{active.title}</span>
          <ChevronDown size={12} />
        </button>
      </Tooltip>
      <PopoverMorph
        anchor={trigger.current}
        placement="above-start"
        align="start"
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        className="approval-mode-popover"
      >
        <div
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            if (confirm) setConfirm(null);
            else {
              close();
              trigger.current?.focus({ preventScroll: true });
            }
          }}
        >
          {confirm ? (
            <div className="approval-confirm" role="group">
              <strong>
                {zh ? "确认开启完全访问？" : "Enable full access?"}
              </strong>
              <p>
                {zh
                  ? "工具可运行命令、联网并修改已获授权的项目外文件。仅在你信任此项目时开启。"
                  : "Tools can run commands, use the network and modify authorized files outside this project. Enable only for trusted projects."}
              </p>
              <footer>
                <Button
                  autoFocus
                  variant="quiet"
                  size="small"
                  disabled={busy}
                  onClick={() => setConfirm(null)}
                >
                  {zh ? "返回" : "Back"}
                </Button>
                <Button
                  size="small"
                  disabled={busy}
                  onClick={() => void select(confirm)}
                >
                  {zh ? "确认完全访问" : "Confirm full access"}
                </Button>
              </footer>
            </div>
          ) : (
            <MenuPanel label={heading}>
              <p>{heading}</p>
              <MenuItems
                autoFocus
                // A pending confirmation or failed save must keep the menu mounted.
                close={() => {}}
                items={options.map((item) => ({
                  role: "menuitemradio",
                  label: item.title,
                  description: item.detail,
                  checked: active.id === item.id,
                  disabled: busy,
                  onSelect: () => void select(item.id),
                }))}
              />
            </MenuPanel>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </PopoverMorph>
    </>
  );
}

function ProjectMenu({
  projectId,
  running,
}: {
  projectId: string;
  running: boolean;
}) {
  const { tools } = useApplicationServices();
  const zh = useTranslation().i18n.language.startsWith("zh");
  const defaults = useDefaultOptions();
  const base = useProjectAccessOptions();
  const smart = defaults.find(o => o.id === "smart")!;
  const options = [base[0], { ...smart, id: "smart" as const, summary: smart.detail }, ...base.slice(1)];
  const [policy, setPolicy] = useState<{
    access: ProjectAccess | undefined;
    fallback: ApprovalMode;
  }>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // An inherited policy is a real response, distinct from a pending read.
  usePagePreparation(!policy && !failed);
  useLayoutEffect(() => {
    let live = true,
      revision = 0;
    const read = async () => {
      const ticket = ++revision;
      try {
        // This project-only projection is synchronous at the provider. A
        // single call is scoped to the slot lifetime. Keep subscription
        // cancellation and discard late responses after changes/unmount.
        const snapshot = await tools.projectApprovals(projectId);
        if (!live || ticket !== revision) return;
        setPolicy({ access: snapshot.projectAccess, fallback: snapshot.mode });
        setFailed(false);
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
  const save = async (value: ProjectAccess) => {
    setBusy(true);
    setFailed(false);
    try {
      await tools.setProjectAccess(projectId, value);
      setPolicy({ access: value, fallback: policy?.fallback ?? "ask" });
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const current = options.find((o) => o.id === policy?.access);
  const inherited = defaults.find((o) => o.id === (policy?.fallback ?? "ask"))!;
  const heading = zh ? "项目权限" : "Project permissions";
  return (
    <PermissionMenu
      project
      running={running}
      heading={
        current
          ? heading
          : heading + (zh ? " · 沿用默认设置" : " · Using default")
      }
      active={current ?? { ...inherited, id: "inherited" }}
      options={options.map((item) => ({ ...item, detail: item.summary }))}
      busy={busy}
      error={
        failed
          ? zh
            ? "请检查工具插件后重试。"
            : "Check the tools plugin and try again."
          : ""
      }
      onSelect={save}
    />
  );
}

// A launched agent retains its original approval mode. It never consumes
// the current global preference or its change notifications.
function LaunchMode({ mode }: { mode: ApprovalMode }) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const active = useDefaultOptions().find((item) => item.id === mode)!;
  const Icon = active.icon;
  const description = zh
    ? "沿用启动智能体时的权限设置"
    : "Uses the agent’s permissions at launch";
  return (
    <Tooltip content={active.title + " · " + description}>
      <button
        type="button"
        aria-disabled="true"
        aria-label={active.title}
        className="approval-mode-readonly"
        data-mode={mode}
      >
        <Icon size={14} />
        <span>{active.title}</span>
        <Lock size={12} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

function DefaultMenu() {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const {
    mode,
    ready,
    busy,
    error,
    update,
    confirmFull,
    cancelFull,
    approveFull,
  } = useApprovalMode();
  usePagePreparation(!ready && !error);
  const options = useDefaultOptions();
  const active = options.find((item) => item.id === mode)!;
  if (!ready) return error ? <small role="alert">{error}</small> : null;
  return (
    <>
      <PermissionMenu
        heading={zh ? "操作权限" : "Action permissions"}
        active={active}
        options={options}
        busy={busy}
        error={error}
        onSelect={update}
      />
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
