import React, { useEffect, useRef, useState } from "react";
import type { PluginHostEntryProps } from "@yomni/contracts";
import { useSlots } from "@yomni/plugin-sdk/slot-react";
import { ContributionDisclosure } from "@yomni/ui/chat";
import {
  Button,
  CapsuleButton,
  Dialog,
  Input,
  Textarea,
  ToggleRow,
  Tooltip,
  UiProvider,
  useLabel,
  PopoverMorph,
  MenuSurface,
  MenuPanel,
  MenuAction,
  Menu,
} from "@yomni/ui";
import {
  List,
  Folder,
  FolderOpen,
  GitBranch,
  GitFork,
  CircleDot,
  Upload,
  ChevronDown,
  Plus,
  Play,
  Settings,
  CheckCircle2,
  ListChecks,
  Wrench,
  Code2,
  RefreshCw,
  Check,
} from "@yomni/ui/icons";
import css from "@yomni/ui/host-styles.css";
import tokensCss from "@yomni/ui/tokens.css";
import controlsCss from "@yomni/ui/shared-controls.css";
import capsuleCss from "@yomni/ui/capsule-toolbar.css";
import menuCss from "@yomni/ui/menu.css";
import tooltipCss from "@yomni/ui/tooltip.css";
import styles from "./style.css";
import type { ProjectState } from "../src/index";
import type { ProjectScript } from "../src/scripts";

const icons = {
  play: Play,
  test: CheckCircle2,
  lint: ListChecks,
  configure: Wrench,
  build: Wrench,
  debug: Code2,
};
const iconLabels = {
  play: "运行",
  test: "测试",
  lint: "检查",
  configure: "配置",
  build: "构建",
  debug: "调试",
};
function ScriptIcon({ icon }: { icon?: string }) {
  const Icon = icons[icon as keyof typeof icons] ?? Play;
  return <Icon size={16} />;
}

export default function ProjectEntry({
  api,
  snapshot: initial,
  active,
  overlayRoot,
}: PluginHostEntryProps) {
  const [snapshot, setSnapshot] = useState(initial);
  const [open, setOpen] = useState(false);
  // The header needs only the capsule. Install the dialog and form rules
  // on first use and keep them for menu exit animations and nested dialogs.
  const [expandedStyles, setExpandedStyles] = useState(false);
  useEffect(() => {
    if (open) setExpandedStyles(true);
  }, [open]);
  const trigger = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState("");
  const current = useRef(initial);
  current.current = snapshot;
  const reading = useRef(false);
  const read = async () => {
    if (reading.current) return;
    reading.current = true;
    try {
      const next = await api.snapshot();
      current.current = next;
      setSnapshot(next);
    } catch {
      setError("无法刷新项目，请检查插件授权后重试。");
    } finally {
      reading.current = false;
    }
  };
  useEffect(() => {
    let alive = true;
    const update = async () => {
      const next = await api.snapshot();
      if (alive) {
        current.current = next;
        setSnapshot(next);
      }
    };
    const stop = api.onChanged(() => void update().catch(() => {}));
    return () => {
      alive = false;
      stop();
    };
  }, [api]);
  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);
  const act = async (id: string, value?: string) => {
    setError("");
    try {
      const next = await api.action(id, value);
      current.current = next;
      setSnapshot(next);
      return true;
    } catch {
      setError("操作未完成，请刷新状态、检查插件权限后重试。");
      return false;
    }
  };
  useEffect(() => {
    if (!open || !active) return;
    void act("refresh");
    let ticks = 0;
    const timer = setInterval(() => {
      if ((current.current.view.data as ProjectState)?.job?.state === "running")
        void read();
      else if (++ticks >= 20) {
        ticks = 0;
        void act("refresh");
      }
    }, 500);
    return () => clearInterval(timer);
  }, [open, active, api]);
  const data = snapshot.view.data as ProjectState;
  const theme = initial.theme ?? snapshot.theme;
  const entryLabel = snapshot.locale.startsWith("zh")
    ? "项目操作"
    : "Project actions";
  const vars = Object.entries(theme?.colors ?? {})
    .map(([key, value]) => `--yomni-${key}:${value};`)
    .join("");
  return (
    <>
      <style>
        {((open || expandedStyles) ? css.replaceAll(":root", ":host") : tokensCss + controlsCss) +
          capsuleCss +
          menuCss +
          tooltipCss +
          styles +
          `:host{${vars}color-scheme:${theme?.mode ?? "light"};}`}
      </style>
      <UiProvider
        theme={theme?.mode ?? "light"}
        density="compact"
        locale={snapshot.locale.startsWith("zh") ? "zh-CN" : "en"}
        inheritTheme
        portalContainer={overlayRoot}
      >
        {!snapshot.view.hidden && (
          <CapsuleButton
            ref={trigger}
            title={entryLabel}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            <List size={16} />
          </CapsuleButton>
        )}
        <PopoverMorph
          open={open && active}
          onOpenChange={setOpen}
          anchor={trigger.current}
          align="end"
          interactionBoundary={overlayRoot}
          className="project-card-popover"
        >
          <ProjectCard
            api={api}
            data={data}
            active={open && active}
            act={act}
            error={error}
          />
        </PopoverMorph>
      </UiProvider>
    </>
  );
}
function ProjectCard({
  api,
  data,
  active,
  act,
  error,
}: {
  api: PluginHostEntryProps["api"];
  data: ProjectState;
  active: boolean;
  act(id: string, value?: string): Promise<boolean>;
  error: string;
}) {
  const label = useLabel();
  const more = (count: number) => label(`展开其余 ${count} 项`, `Show ${count} more`);
  const less = label("收起", "Show fewer");
  const workspace = useSlots({
    api,
    slot: "yomni.project-actions.workspace",
    context: {},
    active,
  });
  const review = useSlots({
    api,
    slot: "yomni.project-actions.review",
    context: {},
    active,
  });
  const actions = useSlots({
    api,
    slot: "yomni.project-actions.actions",
    context: {},
    active,
  });
  const [script, setScript] = useState<Partial<ProjectScript>>();
  const [setup, setSetup] = useState<ProjectScript>();
  const setupEnabled = Boolean(setup && data.worktreeSetup?.includes(setup.id));
  const setupTitle = label("工作树初始化", "Worktree setup");
  const [commit, setCommit] = useState<{ push: boolean; repositoryId:string }>();
  const [message, setMessage] = useState("");
  const [includeAll, setIncludeAll] = useState(false);
  const [branches, setBranches] = useState(false);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const submitted = useRef<string | undefined>(undefined);
  const [deleting, setDeleting] = useState(false);
  const busy = data.job?.state === "running";
  const preferred =
    data.scripts.find((item) => item.id === data.preferredScript) ??
    data.scripts[0];
  useEffect(() => {
    if (!submitted.current || data.job?.id !== submitted.current || busy)
      return;
    submitted.current = undefined;
    setSaving(false);
    if (data.job?.state === "done") {
      setScript(undefined);
      setSetup(undefined);
      setCommit(undefined);
      setDeleting(false);
    }
  }, [data.job?.id, data.job?.state]);
  const runGit = (id: string, value?: string, repositoryId = data.repositoryId ?? ".") =>
    act(id, JSON.stringify({repositoryId, value}));
  const submit = async (id: string, value: string) => {
    if (saving || busy) return;
    setSaving(true);
    if (!(await (id === "commit" ? runGit(id,value,commit?.repositoryId) : act(id,value)))) {
      setSaving(false);
      return;
    }
    // The action response carries the scheduled job; the next snapshot owns completion.
    const next = await api.snapshot();
    const job = (next.view.data as ProjectState).job;
    submitted.current = job?.id;
    if (job?.state !== "running") {
      submitted.current = undefined;
      setSaving(false);
      if (job?.state === "done") {
        setScript(undefined);
        setSetup(undefined);
        setCommit(undefined);
        setDeleting(false);
      }
    }
  };
  const startCommit = (push: boolean) => {
    setMessage("");
    setIncludeAll(false);
    setCommit({ push, repositoryId:data.repositoryId ?? "." });
  };
  const quickPush =
    data.git.repository && data.git.files === 0 && !!data.git.upstream;
  const scriptAnchor = useRef<HTMLDivElement>(null);
  const [scriptMenu, setScriptMenu] = useState(false);
  const branchAnchor = useRef<HTMLButtonElement>(null);
  const git = data.git;
  const repositories = data.repositories?.filter(item => item.kind === "git") ?? [];
  return (
    <>
      <MenuSurface className="project-card" aria-label="项目操作卡片">
        <div className="project-group">
          {workspace.contributions.length ? (
            <ContributionDisclosure
              items={workspace.contributions}
              visibleCount={1}
              render={(item) => workspace.render([item])}
              moreLabel={more}
              lessLabel={less}
            />
          ) : (
            <div className="project-row workspace-fallback">
              <Folder size={16} />
              <span>{data.workspace}</span>
            </div>
          )}
          <Button
            variant="ghost"
            className="project-row"
            disabled={busy}
            onClick={() => void act("reveal")}
          >
            <FolderOpen size={16} />
            <span>在文件管理器中打开</span>
          </Button>
          {data.folders && <Menu
            label={label("关联目录","Related folders")}
            triggerContent={<><Folder size={16}/><span>{label("关联目录","Related folders")}</span><ChevronDown size={14}/></>}
            className="project-directory-menu"
            items={[{label:label("关联目录…","Attach folder…"), icon:Plus, disabled:busy, onSelect:()=>void act("attach-folder")}, ...data.folders.map(folder=>({
              label:label(`移除关联 · ${folder.name}`,`Detach · ${folder.name}`), disabled:busy, onSelect:()=>void act("detach-folder",folder.resourceId),
            }))]}
          />}
          {repositories.length >= 2 && <Button variant="ghost" className="project-row" disabled={busy} onClick={() => void act("group-worktrees")}>
            <GitFork size={16} /><span>{label("多仓工作树", "Multi-repository worktrees")}</span>
          </Button>}
          {preferred ? (
            <div className="project-split" ref={scriptAnchor}>
              <Button
                variant="ghost"
                className="project-row"
                disabled={busy}
                onClick={() => void act("run-script", preferred.id)}
              >
                <ScriptIcon icon={preferred.icon} />
                <span>{preferred.name}</span>
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="选择项目脚本"
                aria-expanded={scriptMenu}
                onClick={() => setScriptMenu((value) => !value)}
              >
                <ChevronDown size={14} />
              </Button>
            </div>
          ) : (
            <Button
              variant="ghost"
              className="project-row"
              onClick={() => setScript({ name: "", command: "", icon: "play" })}
            >
              <Plus size={16} />
              <span>添加项目脚本</span>
            </Button>
          )}
        </div>
        <div className="project-group">
          {(repositories.length > 1 || (repositories.length === 1 && repositories[0]?.id !== ".")) && <Menu
            label={label("选择仓库","Select repository")}
            triggerContent={<><GitFork size={16}/><span>{repositories.find(item=>item.id===data.repositoryId)?.name}</span><ChevronDown size={14}/></>}
            className="project-directory-menu"
            items={repositories.map(item=>({label:item.name,checked:item.id===data.repositoryId,disabled:busy,onSelect:()=>void act("select-repository",item.id)}))}
          />}
          {!git.repository ? (
            <Button
              variant="ghost"
              className="project-row"
              disabled={busy}
              onClick={() => void act("init")}
            >
              <GitFork size={16} />
              <span>
                {busy && data.job?.action === "init"
                  ? "正在初始化…"
                  : "初始化 Git"}
              </span>
            </Button>
          ) : (
            <>
              <Button
                ref={branchAnchor}
                variant="ghost"
                className="project-row"
                aria-label="选择分支"
                aria-expanded={branches}
                disabled={busy}
                onClick={() => setBranches((value) => !value)}
              >
                <GitBranch size={16} />
                <span>{git.branch || "分离的 HEAD"}</span>
                <ChevronDown size={14} />
              </Button>
              <div className="project-split">
                <Tooltip
                  content={
                    busy
                      ? data.job!.label
                      : quickPush
                        ? "推送当前分支"
                        : "提交当前改动"
                  }
                >
                  <Button
                    variant="ghost"
                    className="project-row"
                    disabled={busy || (!git.files && !quickPush)}
                    onClick={() =>
                      quickPush ? void runGit("push") : startCommit(false)
                    }
                  >
                    {quickPush ? <Upload size={16} /> : <CircleDot size={16} />}
                    <span>
                      {busy
                        ? `${data.job!.label}…`
                        : quickPush
                          ? "推送"
                          : "提交改动"}
                    </span>
                  </Button>
                </Tooltip>
                <Menu
                  label="Git 操作"
                  triggerContent={<ChevronDown size={14} />}
                  items={[
                    {
                      label: "提交",
                      icon: CircleDot,
                      disabled: busy || !git.files,
                      onSelect: () => startCommit(false),
                    },
                    {
                      label: "提交并推送",
                      icon: Upload,
                      disabled: busy || !git.files || !git.upstream,
                      onSelect: () => startCommit(true),
                    },
                    {
                      label: "推送",
                      icon: Upload,
                      disabled: busy || !git.upstream,
                      onSelect: () => void runGit("push"),
                    },
                    {
                      label: "拉取",
                      icon: RefreshCw,
                      disabled: busy || !git.upstream,
                      onSelect: () => void runGit("pull"),
                    },
                  ]}
                />
              </div>
              <ContributionDisclosure
                items={review.contributions}
                visibleCount={1}
                render={(item) => review.render([item])}
                moreLabel={more}
                lessLabel={less}
              />
              {(!data.repositories || repositories.some(item=>item.id===".")) && <Button className="project-row" variant="ghost" onClick={() => void act("compare-models")}>
                <GitFork size={16} /><span>{label("模型对比", "Compare models")}</span>
              </Button>}
            </>
          )}
        </div>
        {!!actions.contributions.length && (
          <div className="project-group">
            <ContributionDisclosure
              items={actions.contributions}
              visibleCount={2}
              render={(item) => actions.render([item])}
              moreLabel={more}
              lessLabel={less}
            />
          </div>
        )}
        {(error ||
          data.error ||
          workspace.error ||
          review.error ||
          actions.error) && (
          <p role="alert" className="project-error">
            {error ||
              data.error ||
              "部分项目入口不可用，请检查提供插件是否启用后重试。"}
          </p>
        )}
      </MenuSurface>
      <PopoverMorph
        open={scriptMenu}
        onOpenChange={setScriptMenu}
        anchor={scriptAnchor.current}
        align="end"
        className="project-menu"
      >
        <MenuSurface>
          <MenuPanel label="项目脚本">
            {data.scripts.map((item) => (
              <div className="project-script-option" key={item.id}>
                <MenuAction
                  icon={<ScriptIcon icon={item.icon} />}
                  disabled={busy}
                  onSelect={() => {
                    setScriptMenu(false);
                    void act("run-script", item.id);
                  }}
                >
                  {item.name}
                </MenuAction>
                {item.runOnWorktreeCreate ? (
                  <Tooltip content={setupTitle}>
                    <Button variant="ghost" size="icon" disabled={busy}
                      aria-label={`${setupTitle} · ${item.name}`}
                      onClick={() => { setScriptMenu(false); setSetup(item); }}>
                      {data.worktreeSetup?.includes(item.id) ? <Check size={14} /> : <Wrench size={14} />}
                    </Button>
                  </Tooltip>
                ) : item.source !== "repository" && <Tooltip content={`编辑 ${item.name}`}>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`编辑 ${item.name}`}
                    onClick={() => {
                      setScriptMenu(false);
                      setScript(item);
                    }}
                  >
                    <Settings size={14} />
                  </Button>
                </Tooltip>}
              </div>
            ))}
            <MenuAction
              icon={<Plus size={16} />}
              onSelect={() => {
                setScriptMenu(false);
                setScript({ name: "", command: "", icon: "play" });
              }}
            >
              添加项目脚本
            </MenuAction>
          </MenuPanel>
        </MenuSurface>
      </PopoverMorph>
      <PopoverMorph
        open={branches}
        onOpenChange={setBranches}
        anchor={branchAnchor.current}
        align="end"
        className="project-menu"
      >
        <MenuSurface>
          <MenuPanel label="分支">
            <Input
              label="搜索或创建分支"
              hideLabel
              aria-label="搜索或创建分支"
              placeholder="搜索或创建分支…"
              value={query}
              onChange={setQuery}
            />
            <div className="project-branch-list">
              {git.branches
                .filter((item) =>
                  item.toLowerCase().includes(query.toLowerCase()),
                )
                .map((item) => (
                  <MenuAction
                    key={item}
                    icon={<GitBranch size={16} />}
                    trailing={
                      item === git.branch ? <Check size={14} /> : undefined
                    }
                    onSelect={() => {
                      setBranches(false);
                      void runGit("switch", item);
                    }}
                  >
                    {item}
                  </MenuAction>
                ))}
            </div>
            {query.trim() && !git.branches.includes(query.trim()) && (
              <MenuAction
                icon={<Plus size={16} />}
                onSelect={() => {
                  setBranches(false);
                  void runGit("create-branch", query.trim());
                }}
              >
                创建分支 “{query.trim()}”
              </MenuAction>
            )}
          </MenuPanel>
        </MenuSurface>
      </PopoverMorph>
      <Dialog
        open={setup !== undefined}
        onOpenChange={(open) => { if (!open && !saving) setSetup(undefined); }}
        title={setupTitle}
        size="compact"
        footer={<Button disabled={saving || busy || !setup} onClick={() => void submit(
          "set-worktree-setup", JSON.stringify({ id: setup?.id, enabled: !setupEnabled }),
        )}>{setupEnabled ? label("关闭自动运行", "Turn off automatic runs") : label("在工作树中启用", "Enable for worktrees")}</Button>}
      >
        <p>{label("首次使用关联工作树时，在模型开始前运行此命令。", "Run this command before the agent starts in each linked worktree.")}</p>
        <pre>{setup?.command}</pre>
        {data.error && <p role="alert">{data.error}</p>}
      </Dialog>
      <Dialog
        open={script !== undefined}
        onOpenChange={(value) => {
          if (!value && !saving) {
            setScript(undefined);
            setDeleting(false);
          }
        }}
        title={script?.id ? "编辑项目脚本" : "添加项目脚本"}
        size="compact"
        footerStart={
          script?.id && (
            <Button
              variant="ghost"
              className="project-danger"
              disabled={saving}
              onClick={() => setDeleting(true)}
            >
              删除
            </Button>
          )
        }
        footer={
          <>
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => setScript(undefined)}
            >
              取消
            </Button>
            <Button
              disabled={
                saving ||
                busy ||
                !script?.name?.trim() ||
                !script.command?.trim()
              }
              onClick={() => void submit("save-script", JSON.stringify(script))}
            >
              {saving ? "保存中…" : "保存"}
            </Button>
          </>
        }
      >
        <div className="project-form">
          <Input
            label="脚本名称"
            aria-label="脚本名称"
            maxLength={80}
            value={script?.name ?? ""}
            onChange={(name) =>
              setScript((previous) => ({ ...previous, name }))
            }
          />
          <div className="project-icon-picker">
            {Object.entries(icons).map(([key, Icon]) => (
              <Tooltip
                key={key}
                content={iconLabels[key as keyof typeof iconLabels]}
              >
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={iconLabels[key as keyof typeof iconLabels]}
                  aria-pressed={script?.icon === key}
                  onClick={() =>
                    setScript((previous) => ({ ...previous, icon: key }))
                  }
                >
                  <Icon size={16} />
                </Button>
              </Tooltip>
            ))}
          </div>
          <Textarea
            label="脚本命令"
            aria-label="脚本命令"
            maxLength={8000}
            rows={4}
            value={script?.command ?? ""}
            onChange={(event) =>
              setScript((previous) => ({
                ...previous,
                command: event.target.value,
              }))
            }
          />
          {data.error && (
            <p role="alert" className="project-error">
              {data.error}
            </p>
          )}
        </div>
      </Dialog>
      <Dialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`删除 “${script?.name ?? ""}”？`}
        size="compact"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(false)}>
              取消
            </Button>
            <Button
              variant="ghost"
              className="project-danger"
              disabled={saving}
              onClick={() => void submit("delete-script", script?.id ?? "")}
            >
              删除
            </Button>
          </>
        }
      >
        删除后将无法从项目脚本菜单运行此命令。
      </Dialog>
      <Dialog
        open={commit !== undefined}
        onOpenChange={(value) => {
          if (!value && !saving) setCommit(undefined);
        }}
        title={commit?.push ? "提交并推送" : "提交改动"}
        size="compact"
        footer={
          <>
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => setCommit(undefined)}
            >
              取消
            </Button>
            <Button
              disabled={saving || busy || !message.trim()}
              onClick={() =>
                void submit(
                  "commit",
                  JSON.stringify({
                    message,
                    includeAll,
                    push: commit?.push ?? false,
                  }),
                )
              }
            >
              {saving ? "提交中…" : "提交"}
            </Button>
          </>
        }
      >
        <div className="project-form">
          <div className="project-branch">
            <GitBranch size={16} />
            {git.branch || "分离的 HEAD"}
          </div>
          <Textarea
            label="提交说明"
            hideLabel
            aria-label="提交说明"
            placeholder="填写提交说明…"
            maxLength={1200}
            rows={4}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
          />
          <ToggleRow
            label="包含全部改动"
            checked={includeAll}
            onCheckedChange={setIncludeAll}
          />
          {data.error && (
            <p role="alert" className="project-error">
              {data.error}
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}
