import React, { useEffect, useState } from "react";
import { Menu } from "@yomni/ui";
import { Folder, GitFork, GitBranch, ChevronDown } from "@yomni/ui/icons";

interface State {
  workspace: string;
  repository: boolean;
  current?: string;
  settings: { enabled: boolean; ref: string };
  entries: {
    id: string;
    resourceId: string;
    name: string;
    branch?: string;
    state: string;
    primary: boolean;
  }[];
  branches: string[];
}
interface Api {
  signal: AbortSignal;
  command: { execute<T>(id: string, input: unknown): Promise<T> };
}
export default function WorkspaceEntry({ api }: { api: Api }) {
  const [data, setData] = useState<State>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = async () => {
    try {
      const next = await api.command.execute<State>(
        "yomni.worktrees.project.load",
        {},
      );
      if (!api.signal.aborted) {
        setData(next);
        setError("");
      }
    } catch {
      if (!api.signal.aborted)
        setError("无法读取工作区，请检查 Git 与工作树插件权限后重试。");
    }
  };
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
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
      if (!api.signal.aborted)
        setError(
          "无法切换工作区，请先等待当前任务结束、关闭此会话的终端，再重新选择。",
        );
    } finally {
      if (!api.signal.aborted) setBusy(false);
    }
  };
  return (
    <>
      <style>{`.workspace-project-menu{width:100%;min-height:30px}.workspace-project-menu>.yomni-menu-trigger{position:static;transform:none;opacity:1;display:flex;color:var(--yomni-ink);width:100%;height:30px;justify-content:flex-start;gap:10px;font-size:13px;font-weight:400;padding:0 8px}.workspace-project-menu>.yomni-menu-trigger>span{flex:1;overflow:hidden;text-overflow:ellipsis;text-align:left}.workspace-project-menu>.yomni-menu-trigger>svg{color:var(--yomni-muted);flex-shrink:0}.workspace-project-error{margin:5px 8px;font-size:12px;color:var(--yomni-danger)}`}</style>
      <Menu
        className="workspace-project-menu"
        label="选择工作区"
        onOpenChange={(open) => {
          if (open) void load();
        }}
        triggerContent={
          <>
            <Folder size={16} />
            <span>
              {data?.workspace ?? "工作目录"}
              {data?.settings.enabled ? " · 新建工作树" : ""}
            </span>
            <ChevronDown size={14} />
          </>
        }
        items={[
          {
            label: "当前目录",
            icon: Folder,
            checked: !data?.settings.enabled && !data?.current,
            disabled: busy || !data?.repository,
            onSelect: () => void select("local"),
          },
          {
            label: "新建工作树",
            icon: GitFork,
            checked: Boolean(data?.settings.enabled),
            disabled: busy || !data?.repository,
            onSelect: () => void select("new"),
          },
          ...(data?.settings.enabled
            ? [
                {
                  label: `基准分支：${data.settings.ref}`,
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
              label: item.branch ? `${item.name} · ${item.branch}` : item.name,
              icon: GitFork,
              checked: item.resourceId === data.current,
              separatorBefore: index === 0,
              disabled: busy,
              onSelect: () => void select(item.id),
            })) ?? []),
        ]}
      />
      {error && (
        <p role="alert" className="workspace-project-error">
          {error}
        </p>
      )}
    </>
  );
}
