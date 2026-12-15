import React, { useEffect, useId, useRef, useState } from "react";
import {
  Button,
  Dialog,
  DialogNotice,
  Menu,
  Select,
  Textarea,
  useUi,
} from "@yomni/ui";
import {
  ChevronDown,
  Folder,
  GitBranch,
  GitFork,
  ListTodo,
} from "@yomni/ui/icons";
import {
  worktreeNoteLimit,
  worktreeProgressStatuses,
  type WorktreeProgress,
} from "../shared/worktree-progress";

const english = {
  selectWorkspace: "Select workspace",
  directory: "Working directory",
  currentDirectory: "Current directory",
  newWorktree: "New worktree",
  baseBranch: "Base branch",
  progress: "Worktree progress",
  stage: "Stage",
  note: "Note",
  cancel: "Cancel",
  save: "Save",
  loadError:
    "Could not read workspaces. Check Git and the worktree plugin permissions, then try again.",
  selectError:
    "Could not switch workspaces. Wait for the current task to finish and close this conversation’s terminal, then try again.",
  saveError:
    "Could not save progress. Check that this worktree still exists and try again.",
  statuses: {
    todo: "To do",
    "in-progress": "In progress",
    "in-review": "In review",
    completed: "Complete",
  },
};
const chinese: typeof english = {
  selectWorkspace: "选择工作区",
  directory: "工作目录",
  currentDirectory: "当前目录",
  newWorktree: "新建工作树",
  baseBranch: "基准分支",
  progress: "工作树进度",
  stage: "阶段",
  note: "备注",
  cancel: "取消",
  save: "保存",
  loadError: "无法读取工作区，请检查 Git 与工作树插件权限后重试。",
  selectError:
    "无法切换工作区，请先等待当前任务结束、关闭此会话的终端，再重新选择。",
  saveError: "无法保存进度，请确认工作树仍存在后重试。",
  statuses: {
    todo: "待办",
    "in-progress": "进行中",
    "in-review": "待审查",
    completed: "已完成",
  },
};

interface WorkspaceEntry {
  id: string;
  resourceId: string;
  name: string;
  branch?: string;
  state: string;
  primary: boolean;
  progress?: WorktreeProgress;
}

interface State {
  workspace: string;
  repository: boolean;
  current?: string;
  settings: { enabled: boolean; ref: string };
  entries: WorkspaceEntry[];
  branches: string[];
}
interface Api {
  signal: AbortSignal;
  command: { execute<T>(id: string, input: unknown): Promise<T> };
}
export default function WorkspaceEntry({ api }: { api: Api }) {
  const { locale } = useUi();
  const t = locale.startsWith("zh") ? chinese : english;
  const [data, setData] = useState<State>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"loadError" | "selectError">();
  const [draft, setDraft] = useState<
    WorktreeProgress & { id: string; name: string }
  >();
  const [saveError, setSaveError] = useState(false);
  const requestId = useRef(0);
  const loading = useRef(false);
  const saving = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const load = async () => {
    const request = ++requestId.current;
    loading.current = true;
    try {
      const next = await api.command.execute<State>(
        "yomni.worktrees.project.load",
        {},
      );
      if (!api.signal.aborted && request === requestId.current) {
        setData((previous) => previous && JSON.stringify(previous) === JSON.stringify(next)
          ? previous : next);
        setError(undefined);
      }
    } catch {
      if (!api.signal.aborted && request === requestId.current)
        setError("loadError");
    } finally {
      if (request === requestId.current) loading.current = false;
    }
  };
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const poll = () => {
      if (!loading.current && !api.signal.aborted && !document.hidden) void load();
    };
    const resume = () => {
      clearInterval(timer);
      if (document.hidden || api.signal.aborted) return;
      poll();
      timer = setInterval(poll, 10_000);
    };
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      requestId.current++;
      loading.current = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [api.signal]);
  const select = async (id: string, ref?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.command.execute("yomni.worktrees.project.select", {
        id,
        ...(ref ? { ref } : {}),
      });
      await load();
    } catch {
      if (!api.signal.aborted) setError("selectError");
    } finally {
      if (!api.signal.aborted) setBusy(false);
    }
  };
  const saveProgress = async () => {
    if (!draft || saving.current) return;
    saving.current = true;
    setBusy(true);
    setSaveError(false);
    try {
      const progress = await api.command.execute<WorktreeProgress>(
        "yomni.worktrees.project.progress.update",
        { id: draft.id, status: draft.status, note: draft.note },
      );
      if (api.signal.aborted) return;
      setData(
        (current) =>
          current && {
            ...current,
            entries: current.entries.map((entry) =>
              entry.id === draft.id ? { ...entry, progress } : entry,
            ),
          },
      );
      setDraft(undefined);
      void load();
    } catch {
      if (!api.signal.aborted) setSaveError(true);
    } finally {
      saving.current = false;
      if (!api.signal.aborted) setBusy(false);
    }
  };
  const progressItems = (data?.entries ?? []).flatMap((item) => {
    if (!item.progress) return [];
    const { progress } = item;
    const name = item.branch && item.branch !== item.name ? `${item.name} · ${item.branch}` : item.name;
    return [
      {
        label: `${name} · ${t.statuses[progress.status]}`,
        onSelect: () => {
          setSaveError(false);
          setDraft({ id: item.id, name, ...progress });
        },
      },
    ];
  });
  return (
    <>
      <style>{`.workspace-project-menu{width:100%;min-height:30px}.workspace-project-menu>.yomni-menu-trigger{position:static;transform:none;opacity:1;display:flex;color:var(--yomni-ink);width:100%;height:30px;justify-content:flex-start;gap:10px;font-size:13px;font-weight:400;padding:0 8px}.workspace-project-menu>.yomni-menu-trigger>span{flex:1;overflow:hidden;text-overflow:ellipsis;text-align:left}.workspace-project-menu>.yomni-menu-trigger>svg{color:var(--yomni-muted);flex-shrink:0}.workspace-project-error{margin:5px 8px;font-size:12px;color:var(--yomni-danger)}`}</style>
      <Menu
        className="workspace-project-menu"
        label={t.selectWorkspace}
        size="compact"
        triggerRef={trigger}
        onOpenChange={(open) => {
          if (open) void load();
        }}
        triggerContent={
          <>
            <Folder size={16} />
            <span>
              {data?.workspace ?? t.directory}
              {data?.settings.enabled ? ` · ${t.newWorktree}` : ""}
            </span>
            <ChevronDown size={14} />
          </>
        }
        items={[
          {
            label: t.currentDirectory,
            icon: Folder,
            checked: !data?.settings.enabled && !data?.current,
            disabled: busy || !data?.repository,
            onSelect: () => void select("local"),
          },
          {
            label: t.newWorktree,
            icon: GitFork,
            checked: Boolean(data?.settings.enabled),
            disabled: busy || !data?.repository,
            onSelect: () => void select("new"),
          },
          ...(data?.settings.enabled
            ? [
                {
                  label: `${t.baseBranch} · ${data.settings.ref}`,
                  icon: GitBranch,
                  children: (data.branches.length
                    ? data.branches
                    : ["HEAD"]
                  ).map((ref) => ({
                    label: ref,
                    checked: data.settings.ref === ref,
                    onSelect: () => void select("new", ref),
                  })),
                },
              ]
            : []),
          ...(data?.entries
            .filter(
              (item) =>
                !item.primary && ["ready", "external"].includes(item.state),
            )
            .map((item, index) => ({
              label: item.branch && item.branch !== item.name ? `${item.name} · ${item.branch}` : item.name,
              icon: GitFork,
              checked: item.resourceId === data.current,
              separatorBefore: index === 0,
              disabled: busy,
              onSelect: () => void select(item.id),
            })) ?? []),
          ...(progressItems.length
            ? [
                {
                  label: t.progress,
                  icon: ListTodo,
                  separatorBefore: true,
                  disabled: busy,
                  children: progressItems,
                  submenuWidth: 215,
                },
              ]
            : []),
        ]}
      />
      <Dialog
        open={draft !== undefined}
        onOpenChange={(open) => {
          if (!open && !saving.current) setDraft(undefined);
        }}
        returnFocusRef={trigger}
        title={t.progress}
        {...(draft ? { description: draft.name } : {})}
        icon={<ListTodo size={16} />}
        size="compact"
        footer={
          <>
            <Button
              type="button"
              size="small"
              disabled={busy}
              onClick={() => setDraft(undefined)}
            >
              {t.cancel}
            </Button>
            <Button
              type="submit"
              form={formId}
              size="small"
              variant="primary"
              disabled={busy}
            >
              {t.save}
            </Button>
          </>
        }
      >
        {draft && (
          <form
            id={formId}
            className="yomni-form"
            onSubmit={(event) => {
              event.preventDefault();
              void saveProgress();
            }}
          >
            <Select
              label={t.stage}
              value={draft.status}
              disabled={busy}
              options={worktreeProgressStatuses.map((status) => ({
                value: status,
                label: t.statuses[status],
              }))}
              onValueChange={(value) => {
                const status = worktreeProgressStatuses.find(
                  (candidate) => candidate === value,
                );
                if (status) setDraft({ ...draft, status });
              }}
            />
            <Textarea
              label={t.note}
              value={draft.note}
              onChange={(event) =>
                setDraft({ ...draft, note: event.currentTarget.value })
              }
              rows={3}
              maxLength={worktreeNoteLimit}
              disabled={busy}
            />
            {saveError && (
              <DialogNotice tone="error">{t.saveError}</DialogNotice>
            )}
          </form>
        )}
      </Dialog>
      {error && (
        <p role="alert" className="workspace-project-error">
          {t[error]}
        </p>
      )}
    </>
  );
}
