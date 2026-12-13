import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
  type CSSProperties,
} from "react";
import type {
  PluginHostWorkbenchProps,
  PluginHostWorkbenchApi,
} from "@yomni/contracts";
import type { ModelLifecycle } from "@yomni/contracts/model-profiles";
import {
  Button,
  IconButton,
  Card,
  CollectionToolbar,
  CollectionScope,
  Select,
  CollectionState,
  CollectionDetailLayout,
  ManagementWorkspace,
  Dialog,
  DialogSection,
  DialogFormGrid,
  Input,
  Textarea,
  Switch,
  Tooltip,
  UiProvider,
  Combobox,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  Menu,
} from "@yomni/ui";
import {
  Clock,
  Plus,
  RefreshCw,
  Search,
  Repeat,
  Play,
  Pause,
  CheckCircle2,
  AlertCircle,
  Trash2,
  Pencil,
  MessageSquare,
  X,
  ChevronDown,
  ArrowLeft,
  ArrowRight,
} from "@yomni/ui/icons";
import type { ScheduledJob } from "../src/store";
import type { Recurrence } from "../src/recurrence";
import uiCss from "@yomni/ui/styles.css";
import schedulerCss from "./style.css";
import { useScheduleSnapshot } from "./use-schedule-snapshot";

const Navigation = createContext<PluginHostWorkbenchApi | null>(null);
function errorText(cause: unknown, zh: boolean): string {
  const detail = String(cause);
  if (/uncertain|review|recover|live run|Dispatch is in progress/i.test(detail))
    return zh
      ? "请先打开执行对话核对本次结果，待运行结束后再恢复计划。"
      : "Review the execution conversation and finish its current run before recovering the schedule.";
  if (
    /future|ISO|timezone|recurrence|weekday|interval|title and prompt/i.test(
      detail,
    )
  )
    return zh
      ? "请检查任务名称、内容、执行时间和重复规则后重试。"
      : "Check the task name, prompt, time and repeat settings, then try again.";
  return zh
    ? "操作未完成，请检查模型和插件授权后刷新重试。"
    : "Check the model and plugin access, then refresh and try again.";
}

export default function SchedulerWorkbench(props: PluginHostWorkbenchProps) {
  return (
    <>
      <style>{uiCss + schedulerCss}</style>
      <Navigation.Provider value={props.api}>
        <Scheduler {...props} />
      </Navigation.Provider>
    </>
  );
}

type Data = {
  jobs: ScheduledJob[];
  projects?: { id: string; name: string }[];
  conversations: { id: string; title: string }[];
  models: {
    profileId: string;
    name: string;
    models: string[];
    modelLifecycle?: Readonly<Record<string, ModelLifecycle>>;
    efforts?: Record<
      string,
      ScheduledJob["target"]["selection"]["reasoningEffort"][]
    >;
  }[];
  canCreate: boolean;
  selectedJobId?: string;
  currentProjectId?: string;
};
const localTime = (time: number) => {
  const date = new Date(time - new Date(time).getTimezoneOffset() * 60000);
  return date.toISOString().slice(0, 16);
};
const editable = (job: ScheduledJob) =>
  !job.runId &&
  !job.uncertain &&
  (!job.chatMessage || ["active", "paused"].includes(job.status)) &&
  !["running", "dispatching"].includes(job.status);

function Scheduler({
  api,
  snapshot: initialSnapshot,
  active,
  overlayRoot,
}: PluginHostWorkbenchProps) {
  const { snapshot, failed, accept } = useScheduleSnapshot(
    api,
    initialSnapshot,
    active,
  );
  const loadError = failed
    ? errorText("snapshot", !snapshot.locale.startsWith("en"))
    : "";
  const [error, setError] = useState("");
  const [busyAction, setBusyAction] = useState<string>(),
    working = useRef(false);
  const busy = busyAction !== undefined;
  const [filter, setFilter] = useState("all"),
    [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditor] = useState<ScheduledJob | "new" | null>(null),
    [remove, setRemove] = useState<ScheduledJob | null>(null);
  const zh = !snapshot?.locale.startsWith("en"),
    t = (en: string, cn: string) => (zh ? cn : en);
  const data = snapshot?.view.data as Data | undefined;
  const jobs = data?.jobs ?? [];
  useEffect(() => {
    if (data?.selectedJobId) {
      setSelected(data.selectedJobId);
      setFilter("all");
      setProjectFilter("all");
      setQuery("");
    }
  }, [data?.selectedJobId]);
  const labels: Record<string, string> = {
    active: t("Scheduled", "等待执行"),
    paused: t("Paused", "已暂停"),
    dispatching: t("Starting", "正在启动"),
    running: t("Running", "执行中"),
    completed: t("Completed", "已完成"),
    error: t("Needs attention", "需处理"),
  };
  const status = (job: ScheduledJob) => (job.uncertain ? "error" : job.status);
  const formats = useMemo(
    () => ({
      clock: new Intl.DateTimeFormat(snapshot.locale, {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
      day: new Intl.DateTimeFormat(snapshot.locale, {
        month: "short",
        day: "numeric",
      }),
    }),
    [snapshot.locale],
  );
  const date = (time: number) =>
    new Date(time).toLocaleString(snapshot?.locale ?? "zh-CN", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  const cadence = (job: ScheduledJob) =>
    job.recurrence
      ? `${{ daily: t("Daily", "每天"), weekdays: t("Weekdays", "工作日"), weekly: t("Weekly", "每周"), custom: t("Custom", "自定义") }[job.recurrence.kind]} · ${job.recurrence.time}`
      : !job.intervalMs
        ? t("One-time", "单次任务")
        : job.intervalMs % 3600000 === 0
          ? t(
              `Every ${job.intervalMs / 3600000} hours`,
              `每 ${job.intervalMs / 3600000} 小时`,
            )
          : t(
              `Every ${job.intervalMs / 60000} minutes`,
              `每 ${job.intervalMs / 60000} 分钟`,
            );
  const projectJobs = useMemo(
    () =>
      jobs.filter(
        (job) =>
          projectFilter === "all" || job.target.projectId === projectFilter,
      ),
    [jobs, projectFilter],
  );
  const filtered = useMemo(
    () =>
      projectJobs
        .filter(
          (job) =>
            (filter === "all" ||
              (filter === "running"
                ? ["running", "dispatching"].includes(status(job))
                : status(job) === filter)) &&
            `${job.title} ${job.prompt}`
              .toLowerCase()
              .includes(query.toLowerCase()),
        )
        .sort((a, b) => a.nextAt - b.nextAt),
    [projectJobs, filter, query],
  );
  const detail = filtered.find((job) => job.id === selected);
  useEffect(() => {
    if (selected && !filtered.some((job) => job.id === selected))
      setSelected(null);
  }, [filtered, selected]);
  async function act(id: string, value?: string) {
    if (working.current) return false;
    working.current = true;
    setBusyAction(id);
    setError("");
    try {
      accept(await api.action(id, value));
      return true;
    } catch (cause) {
      console.warn("Scheduler action failed", cause);
      setError(errorText(cause, zh));
      return false;
    } finally {
      working.current = false;
      setBusyAction(undefined);
    }
  }
  const style = Object.fromEntries(
    Object.entries(snapshot?.theme?.colors ?? {})
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [`--yomni-${key}`, value]),
  ) as CSSProperties;
  const createButton = useRef<HTMLButtonElement>(null);
  const closeEditor = () => {
    setEditor(null);
    setError("");
    requestAnimationFrame(() =>
      createButton.current?.focus({ preventScroll: true }),
    );
  };
  const cancellingMessage = remove?.chatMessage && editable(remove);
  const scopeControl = (
    <CollectionScope label={t("Scope", "管理范围")}>
      <Select
        label={t("Manage scope", "管理范围")}
        value={projectFilter}
        disabled={busy || !!editor}
        width="compact"
        onValueChange={setProjectFilter}
        options={[
          { value: "all", label: t("All projects", "全部项目") },
          { value: "independent", label: t("No project", "未归属项目") },
          ...(data?.projects ?? []).map((item) => ({
            value: item.id,
            label:
              item.id === data?.currentProjectId
                ? t("Current project", "当前项目")
                : item.name,
          })),
        ]}
      />
    </CollectionScope>
  );
  const summaryTabs = [
    ["all", t("All", "全部")],
    ["active", t("Scheduled", "待执行")],
    ["running", t("Running", "执行中")],
    ["paused", t("Paused", "暂停")],
    ["error", t("Attention", "需处理")],
    ["completed", t("Completed", "已完成")],
  ];
  return (
    <UiProvider
      inheritTheme
      theme={snapshot?.theme?.mode ?? "light"}
      accent={snapshot?.theme?.accent ?? "#4141fd"}
      density="compact"
      locale={zh ? "zh-CN" : "en"}
      style={style}
      portalContainer={overlayRoot}
      className="scheduler-scope"
    >
      <ManagementWorkspace
        className="scheduler-page yomni-workbench-collection"
        variant="collection"
        title={t("Scheduled tasks", "定时任务")}
        actions={
          !editor && (
            <>
              <Tooltip content={t("Refresh", "刷新")}>
                <IconButton
                  size="icon"
                  variant="quiet"
                  aria-label={t("Refresh", "刷新")}
                  disabled={busy}
                  aria-busy={busyAction === "refresh" || undefined}
                  onClick={() => void act("refresh")}
                >
                  <RefreshCw size={15} />
                </IconButton>
              </Tooltip>
              <Button
                size="small"
                variant="outline"
                ref={createButton}
                disabled={busy || !data?.canCreate}
                onClick={() => {
                  setError("");
                  setEditor("new");
                }}
              >
                <Plus size={15} />
                {t("New task", "新建任务")}
              </Button>
            </>
          )
        }
      >
        {!editor && (
          <Tabs
            size="small"
            value={filter}
            onValueChange={setFilter}
            variant="underline"
            className="scheduler-task-tabs"
          >
            <TabsList aria-label={t("Task status", "任务状态")}>
              {summaryTabs.map(([key, label]) => (
                <TabsTrigger
                  key={key}
                  value={key!}
                  count={
                    key === "all"
                      ? projectJobs.length
                      : projectJobs.filter((job) =>
                          key === "running"
                            ? ["running", "dispatching"].includes(status(job))
                            : status(job) === key,
                        ).length
                  }
                >
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            <CollectionToolbar
              layout="split"
              className="scheduler-toolbar"
              search={
                <Input
                  label={t("Search tasks", "搜索任务")}
                  hideLabel
                  value={query}
                  onChange={setQuery}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Escape" && query) {
                      event.stopPropagation();
                      setQuery("");
                    } else if (
                      event.key === "Enter" &&
                      query.trim() &&
                      filtered[0]
                    ) {
                      event.preventDefault();
                      setSelected(filtered[0].id);
                    }
                  }}
                  placeholder={t("Search tasks", "搜索任务")}
                  leftIcon={<Search size={15} />}
                />
              }
              actions={scopeControl}
            />
            {error && (
              <div className="scheduler-error" role="alert">
                <AlertCircle size={17} />
                {error}
              </div>
            )}
            <TabsContent value={filter}>
              <CollectionDetailLayout
                list={
                  <section
                    className="scheduler-cards yomni-workbench-rows"
                    aria-label={t("Task list", "任务列表")}
                  >
                    {loadError ? (
                      <CollectionState
                        fill
                        variant="outlined"
                        icon={<AlertCircle />}
                        title={t("Unable to load tasks", "无法加载任务")}
                        error
                        action={
                          <Button
                            size="small"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void act("refresh")}
                          >
                            {t("Try again", "重试")}
                          </Button>
                        }
                      />
                    ) : !data ? (
                      <CollectionState
                        fill
                        variant="outlined"
                        icon={<Clock />}
                        title={t("Loading…", "正在加载…")}
                        busy
                      />
                    ) : !filtered.length ? (
                      <CollectionState
                        fill
                        variant="outlined"
                        icon={jobs.length ? <Search /> : <Clock />}
                        title={
                          jobs.length
                            ? t("No matching tasks", "没有匹配的任务")
                            : t("No scheduled tasks", "暂无定时任务")
                        }
                        action={
                          !jobs.length ? (
                            <Button
                              size="small"
                              variant="primary"
                              disabled={busy || !data.canCreate}
                              onClick={() => setEditor("new")}
                            >
                              {t("Create task", "创建任务")}
                              <ArrowRight size={14} />
                            </Button>
                          ) : (
                            <Button
                              size="small"
                              variant="quiet"
                              onClick={() => {
                                setFilter("all");
                                setProjectFilter("all");
                                setQuery("");
                              }}
                            >
                              {t("Clear filters", "清除筛选")}
                            </Button>
                          )
                        }
                      />
                    ) : (
                      filtered.map((job) => {
                        const state = status(job);
                        const timeLabel =
                          state === "active"
                            ? job.chatMessage
                              ? t("Send at", "发送时间")
                              : t("Next run", "下次执行")
                            : state === "paused"
                              ? t("Paused schedule", "暂停前计划")
                              : state === "running" || state === "dispatching"
                                ? t("Current run", "本次执行")
                                : t("Scheduled time", "计划时间");
                        const repeats = job.recurrence || job.intervalMs;
                        const Kind = job.chatMessage
                          ? MessageSquare
                          : repeats
                            ? Repeat
                            : Clock;
                        const schedule = job.chatMessage
                          ? t("Scheduled message", "预约消息")
                          : cadence(job);
                        const project = data.projects?.find(
                          (item) => item.id === job.target.projectId,
                        )?.name;
                        return (
                          <Card
                            key={job.id}
                            className={`scheduler-card${selected === job.id ? " selected" : ""}`}
                          >
                            <Button
                              variant="quiet"
                              type="button"
                              className="scheduler-card-main"
                              aria-pressed={selected === job.id}
                              aria-label={t(
                                `View task: ${job.title}`,
                                `查看任务：${job.title}`,
                              )}
                              aria-description={[
                                timeLabel,
                                date(job.nextAt),
                                schedule,
                                project,
                                labels[state],
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                              onClick={() => setSelected(job.id)}
                            >
                              <time
                                className="scheduler-card-time"
                                dateTime={new Date(job.nextAt).toISOString()}
                              >
                                <strong>
                                  {formats.clock.format(job.nextAt)}
                                </strong>
                                <span>{formats.day.format(job.nextAt)}</span>
                              </time>
                              <div className="scheduler-card-copy">
                                <h2>{job.title}</h2>
                                <span className="scheduler-card-meta">
                                  <Kind size={13} />
                                  <span>{schedule}</span>
                                  {project && projectFilter === "all" && (
                                    <span className="scheduler-card-project">
                                      {project}
                                    </span>
                                  )}
                                </span>
                              </div>
                              <span className={`scheduler-status ${state}`}>
                                {labels[state]}
                              </span>
                            </Button>
                          </Card>
                        );
                      })
                    )}
                  </section>
                }
                detail={
                  detail && (
                    <ScheduleDetails
                      key={detail.id}
                      job={detail}
                      projects={data?.projects ?? []}
                      zh={zh}
                      locale={snapshot?.locale ?? "zh-CN"}
                      busy={busy}
                      status={status(detail)}
                      label={labels[status(detail)]!}
                      date={date}
                      cadence={cadence}
                      act={act}
                      close={() => setSelected(null)}
                      edit={() => {
                        setError("");
                        setEditor(detail);
                      }}
                      remove={() => setRemove(detail)}
                      onError={setError}
                    />
                  )
                }
              />
            </TabsContent>
          </Tabs>
        )}
        {editor && (
          <>
            <CollectionToolbar
              layout="split"
              className="scheduler-toolbar"
              search={
                <Button variant="quiet" disabled={busy} onClick={closeEditor}>
                  <ArrowLeft size={15} />
                  {t("Back to tasks", "返回任务列表")}
                </Button>
              }
              actions={scopeControl}
            />

            <ScheduleEditor
              key={editor === "new" ? "new" : editor.id}
              job={editor === "new" ? undefined : editor}
              data={data}
              initialProjectId={
                projectFilter === "all" ? "independent" : projectFilter
              }
              zh={zh}
              busy={busy}
              error={error}
              close={closeEditor}
              save={async (value) => {
                if (
                  await act(
                    editor === "new" ? "create" : "edit",
                    JSON.stringify(value),
                  )
                ) {
                  setFilter("all");
                  setQuery("");
                  closeEditor();
                }
              }}
            />
          </>
        )}
      </ManagementWorkspace>

      <Dialog
        open={!!remove}
        onOpenChange={(open) => {
          if (!open) setRemove(null);
        }}
        title={
          cancellingMessage
            ? t("Cancel scheduled message", "取消预约发送")
            : t("Remove scheduled task", "移除定时任务")
        }
        description={
          cancellingMessage
            ? t(
                "This message will no longer be sent. The conversation will be kept.",
                "该消息将不再发送，原对话将保留。",
              )
            : t(
                "Only the schedule is removed. The conversation and any active run are kept.",
                "仅移除计划，不删除执行对话，也不会中止正在运行的任务。",
              )
        }
        footer={
          <>
            <Button variant="quiet" onClick={() => setRemove(null)}>
              {t("Cancel", "取消")}
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                if (remove)
                  void act("remove", remove.id).then((ok) => {
                    if (ok) {
                      setRemove(null);
                      setSelected(null);
                    }
                  });
              }}
            >
              {cancellingMessage
                ? t("Cancel send", "确认取消发送")
                : t("Remove", "确认移除")}
            </Button>
          </>
        }
      >
        <p>{remove?.title}</p>
        {error && <p role="alert">{error}</p>}
      </Dialog>
    </UiProvider>
  );
}

function ScheduleDetails({
  job,
  projects,
  zh,
  locale,
  busy,
  status,
  label,
  date,
  cadence,
  act,
  close,
  edit,
  remove,
  onError,
}: {
  job: ScheduledJob;
  projects: { id: string; name: string }[];
  zh: boolean;
  locale: string;
  busy: boolean;
  status: string;
  label: string;
  date(time: number): string;
  cadence(job: ScheduledJob): string;
  act(id: string, value?: string): Promise<boolean>;
  close(): void;
  edit(): void;
  remove(): void;
  onError(message: string): void;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [allHistory, setAllHistory] = useState(false);
  const [detailTab, setDetailTab] = useState("info");
  const [menuOpen, setMenuOpen] = useState(false);
  const records = [...job.history]
    .filter(
      (record) =>
        record.outcome !== "started" ||
        !job.history.some(
          (item) => item.runId === record.runId && item.outcome !== "started",
        ),
    )
    .reverse();
  const effort = zh
    ? ((
        {
          none: "无",
          minimal: "最小",
          low: "低",
          medium: "中",
          high: "高",
          xhigh: "极高",
        } as Record<string, string>
      )[job.target.selection.reasoningEffort] ??
      job.target.selection.reasoningEffort)
    : job.target.selection.reasoningEffort;
  const navigation = useContext(Navigation);
  const openConversation = (id: string) => {
    void navigation
      ?.openConversation(id)
      .catch((cause) => onError(errorText(cause, zh)));
  };
  return (
    <section
      className="scheduler-detail yomni-workbench-reveal"
      aria-label={t("Task details", "任务详情")}
    >
      <header>
        <Tooltip content={t("Back to tasks", "返回任务列表")}>
          <IconButton
            variant="quiet"
            size="icon"
            className="yomni-collection-detail-back"
            aria-label={t("Back to tasks", "返回任务列表")}
            onClick={close}
          >
            <ArrowLeft size={15} />
          </IconButton>
        </Tooltip>
        <h2>{job.title}</h2>
        <span className={`scheduler-status ${status}`}>{label}</span>
        <Tooltip content={t("Close details", "关闭详情")}>
          <IconButton
            variant="quiet"
            size="icon"
            className="yomni-collection-detail-close"
            aria-label={t("Close details", "关闭详情")}
            onClick={close}
          >
            <X size={16} />
          </IconButton>
        </Tooltip>
      </header>
      <div className="scheduler-plan">
        <small>
          {(job.status === "completed" && !job.intervalMs && !job.recurrence) ||
          job.status === "error"
            ? t("Scheduled time", "计划时间")
            : job.status === "paused"
              ? t("Schedule paused", "计划已暂停")
              : ["running", "dispatching"].includes(job.status)
                ? t("Current run", "本次执行")
                : job.chatMessage
                  ? t("Send at", "发送时间")
                  : t("Next run", "下次执行")}
        </small>
        <strong>{date(job.nextAt)}</strong>
        <span>
          {job.chatMessage ? (
            <MessageSquare size={14} />
          ) : job.recurrence || job.intervalMs ? (
            <Repeat size={14} />
          ) : (
            <Clock size={14} />
          )}
          {job.chatMessage ? t("Scheduled message", "预约消息") : cadence(job)}
        </span>
      </div>
      <div className="scheduler-detail-actions">
        {editable(job) && (
          <Button
            size="small"
            variant="outline"
            disabled={busy}
            onClick={() => void act("runNow", job.id)}
          >
            <Play size={13} />
            {job.chatMessage
              ? t("Send now", "立即发送")
              : t("Run now", "立即执行")}
          </Button>
        )}
        {["active", "running"].includes(job.status) && !job.uncertain && (
          <Button
            size="small"
            variant="outline"
            disabled={busy}
            onClick={() => void act("pause", job.id)}
          >
            <Pause size={13} />
            {t("Pause schedule", "暂停计划")}
          </Button>
        )}
        {job.status === "paused" && editable(job) && (
          <Button
            size="small"
            variant="outline"
            disabled={busy}
            onClick={() => void act("resume", job.id)}
          >
            <Play size={13} />
            {t("Resume schedule", "恢复计划")}
          </Button>
        )}
        <Tooltip
          content={t("Task management", "任务管理")}
          open={menuOpen ? false : undefined}
        >
          <span className="scheduler-menu-wrap">
            <Menu
              className="scheduler-menu"
              size="compact"
              onOpenChange={setMenuOpen}
              label={t("Task management", "任务管理")}
              items={[
                {
                  label: job.chatMessage
                    ? t("Reschedule message", "改期发送")
                    : t("Edit task", "编辑任务"),
                  icon: Pencil,
                  disabled: busy || !editable(job),
                  onSelect: edit,
                },
                {
                  label:
                    job.chatMessage && editable(job)
                      ? t("Cancel scheduled message", "取消预约发送")
                      : t("Remove task", "移除任务"),
                  icon: Trash2,
                  danger: true,
                  separatorBefore: true,
                  disabled: busy || job.status === "dispatching",
                  onSelect: remove,
                },
              ]}
            />
          </span>
        </Tooltip>
      </div>
      {job.error && (
        <div className="scheduler-error">
          <AlertCircle size={15} />
          {job.modelIssue === "MODEL_CONNECTION_RETIRED" ? (
            <>
              {t(
                "The model retired on this connection. Choose another model before running the task.",
                "此连接上的模型已退役。请选择其他模型，再运行任务。",
              )}
              {!job.chatMessage && (
                <Button
                  size="small"
                  variant="quiet"
                  disabled={busy || !editable(job)}
                  onClick={edit}
                >
                  {t("Edit execution model", "编辑执行模型")}
                </Button>
              )}
            </>
          ) : (
            errorText(job.error, zh)
          )}
        </div>
      )}
      {job.uncertain && (
        <Button
          size="small"
          variant="outline"
          disabled={busy}
          onClick={() => void act("recover", job.id)}
        >
          {t("Reviewed outcome, recover", "已核对结果，恢复计划")}
        </Button>
      )}
      <Tabs
        size="small"
        value={detailTab}
        onValueChange={setDetailTab}
        variant="underline"
        className="scheduler-detail-tabs"
      >
        <TabsList aria-label={t("Task detail sections", "任务详情分类")}>
          <TabsTrigger value="info">
            {t("Task information", "任务信息")}
          </TabsTrigger>
          <TabsTrigger value="settings">
            {t("Execution settings", "执行配置")}
          </TabsTrigger>
          <TabsTrigger value="history" count={records.length}>
            {t("Run history", "执行记录")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="info">
          {" "}
          <section className="scheduler-detail-section">
            <h3>
              {job.chatMessage
                ? t("Message", "消息内容")
                : t("Prompt", "任务内容")}
            </h3>
            {job.prompt.length > 220 ? (
              <details className="scheduler-prompt-disclosure">
                <summary>
                  {job.prompt.slice(0, 100)}…{" "}
                  <span>{t("Read more", "展开全文")}</span>
                </summary>
                <p className="scheduler-prompt">{job.prompt}</p>
              </details>
            ) : (
              <p className="scheduler-prompt">{job.prompt}</p>
            )}
          </section>
        </TabsContent>
        <TabsContent value="settings">
          {" "}
          <section className="scheduler-detail-section">
            <dl>
              <dt>{t("Project", "归属项目")}</dt>
              <dd>
                {job.target.projectId === "independent"
                  ? t("Work without a project", "不在项目中工作")
                  : (projects.find((item) => item.id === job.target.projectId)
                      ?.name ?? t("Project unavailable", "项目不可用"))}
              </dd>
              <dt>{t("Model", "模型")}</dt>
              <dd>
                {job.target.selection.model}
                <span className="scheduler-effort">
                  {t("Reasoning", "思考")} · {effort}
                </span>
              </dd>
              <dt>{t("Conversation", "对话方式")}</dt>
              <dd>
                {job.chatMessage ? (
                  job.target.sessionId ? (
                    <Button
                      size="small"
                      variant="quiet"
                      onClick={() => openConversation(job.target.sessionId)}
                    >
                      {t("Open target conversation", "打开目标对话")}
                    </Button>
                  ) : (
                    t("New conversation at send time", "发送时新建对话")
                  )
                ) : job.newConversationEachRun ? (
                  t("New conversation each run", "每次新建对话")
                ) : (
                  t("Reuse task conversation", "复用任务对话")
                )}
              </dd>
            </dl>
          </section>
        </TabsContent>
        <TabsContent value="history">
          {" "}
          <section className="scheduler-detail-section">
            {!records.length ? (
              <CollectionState
                icon={<Clock />}
                title={t("No runs yet", "尚未执行")}
              />
            ) : (
              <ol className="scheduler-history">
                {(allHistory ? records : records.slice(0, 3)).map(
                  (record, index) => {
                    const failed = [
                        "failed",
                        "dispatch failed",
                        "interrupted",
                      ].includes(record.outcome),
                      Icon = failed
                        ? AlertCircle
                        : record.outcome === "completed"
                          ? CheckCircle2
                          : Clock;
                    const outcome =
                      (
                        {
                          started: t("Running", "执行中"),
                          completed: t("Completed", "已完成"),
                          failed: t("Failed", "执行失败"),
                          "dispatch failed": t("Dispatch failed", "启动失败"),
                          cancelled: t("Cancelled", "已取消"),
                          interrupted: t("Interrupted", "已中断"),
                        } as Record<string, string>
                      )[record.outcome] ?? record.outcome;
                    return (
                      <li
                        key={record.runId ?? `${record.at}-${index}`}
                        className={
                          failed
                            ? "is-failed"
                            : record.outcome === "completed"
                              ? "is-completed"
                              : ""
                        }
                      >
                        <details>
                          <summary>
                            <Icon size={14} />
                            <span className="scheduler-history-state">
                              <strong>{outcome}</strong>
                              {record.sessionId && (
                                <Tooltip
                                  content={t(
                                    "Open run conversation",
                                    "打开执行对话",
                                  )}
                                >
                                  <IconButton
                                    size="icon"
                                    variant="quiet"
                                    className="scheduler-history-chat"
                                    aria-label={t(
                                      "Open run conversation",
                                      "打开执行对话",
                                    )}
                                    onClick={(event) => {
                                      event.preventDefault();
                                      event.stopPropagation();
                                      openConversation(record.sessionId!);
                                    }}
                                  >
                                    <MessageSquare size={13} />
                                  </IconButton>
                                </Tooltip>
                              )}
                            </span>
                            <time>{date(record.startedAt ?? record.at)}</time>
                            <ChevronDown
                              size={12}
                              className="scheduler-history-chevron"
                            />
                            <small>
                              {record.durationMs !== undefined
                                ? `${t("Duration", "耗时")} ${(record.durationMs / 1000).toFixed(1)}${t("s", "秒")}`
                                : t("Details", "详情")}
                            </small>
                          </summary>
                          <div className="scheduler-history-detail">
                            <time>
                              {record.startedAt !== undefined ||
                              record.outcome === "started"
                                ? t("Started", "开始")
                                : t("Recorded", "记录时间")}{" "}
                              ·{" "}
                              {new Date(
                                record.startedAt ?? record.at,
                              ).toLocaleString(locale, { hour12: false })}
                            </time>
                            {record.finishedAt !== undefined && (
                              <time>
                                {t("Finished", "结束")} ·{" "}
                                {new Date(record.finishedAt).toLocaleString(
                                  locale,
                                  { hour12: false },
                                )}
                              </time>
                            )}
                          </div>
                        </details>
                      </li>
                    );
                  },
                )}
              </ol>
            )}
            {records.length > 3 && (
              <Button
                size="small"
                variant="quiet"
                className="scheduler-history-more"
                onClick={() => setAllHistory(!allHistory)}
              >
                {allHistory
                  ? t("Show less", "收起记录")
                  : t(
                      `View all ${records.length} runs`,
                      `查看全部 ${records.length} 次执行`,
                    )}
              </Button>
            )}
          </section>
        </TabsContent>
      </Tabs>
    </section>
  );
}

function ScheduleEditor({
  job,
  data,
  initialProjectId,
  zh,
  busy,
  error,
  close,
  save,
}: {
  job?: ScheduledJob;
  data?: Data;
  initialProjectId: string;
  zh: boolean;
  busy: boolean;
  error: string;
  close(): void;
  save(value: unknown): Promise<void>;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [title, setTitle] = useState(job?.title ?? ""),
    [prompt, setPrompt] = useState(job?.prompt ?? ""),
    [at, setAt] = useState(
      localTime(Math.max(job?.nextAt ?? 0, Date.now() + 3600000)),
    );
  const [immediate, setImmediate] = useState(false);
  const [repeatMode, setRepeatMode] = useState(
    job?.recurrence?.kind ?? (job?.intervalMs ? "interval" : "once"),
  );
  const [minutes, setMinutes] = useState(
    String((job?.intervalMs ?? 3600000) / 60000),
  );
  const [time, setTime] = useState(job?.recurrence?.time ?? at.slice(11, 16));
  const [days, setDays] = useState<number[]>(
    job?.recurrence?.days ?? [new Date().getDay()],
  );
  const [every, setEvery] = useState(String(job?.recurrence?.interval ?? 1));
  const [unit, setUnit] = useState<"day" | "week" | "month">(
    job?.recurrence?.unit ?? "week",
  );
  const [advanced, setAdvanced] = useState(!!job?.recurrence?.rrule);
  const [rrule, setRrule] = useState(
    job?.recurrence?.rrule ?? "FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0",
  );
  const timezone =
    job?.recurrence?.timezone ??
    Intl.DateTimeFormat().resolvedOptions().timeZone;
  const calendar = !["once", "interval"].includes(repeatMode);
  const [projectId, setProjectId] = useState(
      job?.target.projectId ?? initialProjectId,
    ),
    [modelChoice, setModelChoice] = useState(() =>
      job
        ? JSON.stringify([
            job.target.selection.profileId,
            job.target.selection.model,
          ])
        : undefined,
    ),
    [validation, setValidation] = useState("");
  const [newConversationEachRun, setNewConversationEachRun] = useState(
    job?.newConversationEachRun ?? false,
  );
  const [reasoningEffort, setReasoningEffort] = useState(
    job?.target.selection.reasoningEffort ?? "medium",
  );
  const choices = (data?.models ?? []).flatMap((profile) =>
    profile.models.map((model) => ({
      profileId: profile.profileId,
      model,
      name: `${profile.name} · ${model}`,
      key: JSON.stringify([profile.profileId, model]),
      lifecycle: profile.modelLifecycle?.[model],
    })),
  );
  const choice =
    modelChoice === undefined
      ? choices.find((item) => item.lifecycle?.state !== "retired")
      : choices.find((item) => item.key === modelChoice);
  const efforts = data?.models.find(
    (item) => item.profileId === choice?.profileId,
  )?.efforts?.[choice?.model ?? ""] ?? ["minimal", "low", "medium", "high"];
  useEffect(() => {
    if (!efforts.includes(reasoningEffort))
      setReasoningEffort(efforts[0] ?? "none");
  }, [data, choice?.key, reasoningEffort]);
  const canSave =
    title.trim() &&
    prompt.trim() &&
    (immediate || at) &&
    data?.canCreate &&
    choice &&
    choice.lifecycle?.state !== "retired";
  if (job?.chatMessage) {
    const future = Date.parse(at) > Date.now();
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) close();
        }}
        title={t("Reschedule message", "改期发送")}
        presentation="inline"
        className="scheduler-editor yomni-workbench-reveal"
        size="form"
        footer={
          <>
            <Button variant="quiet" disabled={busy} onClick={close}>
              {t("Cancel", "取消")}
            </Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!future}
              onClick={() =>
                void save({ id: job.id, at: new Date(at).toISOString() })
              }
            >
              {t("Reschedule", "改期")}
            </Button>
          </>
        }
      >
        <p className="scheduler-message-preview">{job.prompt}</p>
        <Input
          label={t("Send at", "发送时间")}
          type="datetime-local"
          value={at}
          onChange={setAt}
        />
      </Dialog>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={
        job
          ? t("Edit task", "编辑任务")
          : t("New scheduled task", "新建定时任务")
      }
      presentation="inline"
      className="scheduler-editor yomni-workbench-reveal"
      size="form"
      icon={<Clock size={16} />}
      footer={
        <>
          <Button variant="quiet" disabled={busy} onClick={close}>
            {t("Cancel", "取消")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!canSave}
            onClick={() => {
              if (!choice || choice.lifecycle?.state === "retired") return;
              setValidation("");
              const timestamp = Date.parse(at),
                interval = Number(minutes) * 60;
              if (
                !immediate &&
                !calendar &&
                (!Number.isFinite(timestamp) || timestamp <= Date.now())
              ) {
                setValidation(
                  t("Choose a future time.", "请选择未来的执行时间。"),
                );
                return;
              }
              if (
                repeatMode === "interval" &&
                (!Number.isInteger(interval) ||
                  interval < 60 ||
                  interval > 31536000)
              ) {
                setValidation(
                  t(
                    "Interval must be 1 minute to 365 days.",
                    "重复间隔须为 1 分钟至 365 天。",
                  ),
                );
                return;
              }
              if (
                calendar &&
                (!time ||
                  ((!advanced || repeatMode !== "custom") &&
                    (repeatMode === "weekly" ||
                      (repeatMode === "custom" && unit === "week")) &&
                    !days.length))
              ) {
                setValidation(
                  t(
                    "Choose a time and at least one weekday.",
                    "请选择时间及至少一个星期。",
                  ),
                );
                return;
              }
              const recurrence: Recurrence | undefined = calendar
                ? {
                    kind: repeatMode as Recurrence["kind"],
                    time,
                    timezone,
                    anchor:
                      job?.recurrence?.anchor ??
                      localTime(Date.now()).slice(0, 10),
                    days,
                    interval: Number(every),
                    unit,
                    ...(repeatMode === "custom" && advanced ? { rrule } : {}),
                  }
                : undefined;
              void save({
                ...(job ? { id: job.id } : {}),
                projectId,
                selection: {
                  profileId: choice.profileId,
                  model: choice.model,
                  reasoningEffort,
                },
                newConversationEachRun,
                title,
                prompt,
                immediate,
                ...(!immediate && !calendar
                  ? { at: new Date(timestamp).toISOString() }
                  : {}),
                ...(repeatMode === "interval"
                  ? { intervalSeconds: interval }
                  : {}),
                ...(recurrence ? { recurrence } : {}),
              });
            }}
          >
            {t("Save task", "保存任务")}
          </Button>
        </>
      }
    >
      <div className="scheduler-form">
        <DialogSection title={t("Task", "任务")}>
          <div className="scheduler-form-fields">
            <Input
              label={t("Task name", "任务名称")}
              autoFocus
              value={title}
              onChange={setTitle}
              maxLength={200}
            />
            <Textarea
              label={t("Prompt", "任务内容")}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              maxLength={100000}
              rows={3}
            />
          </div>
        </DialogSection>
        <DialogSection title={t("Schedule", "时间规则")}>
          <div className="scheduler-form-fields">
            <Tooltip
              content={t(
                "Runs once after saving; repeating tasks continue at the selected interval.",
                "保存后立即启动一次；周期任务后续按所选日程执行。",
              )}
            >
              <div>
                <Switch
                  label={t("Run immediately", "立即执行")}
                  checked={immediate}
                  onCheckedChange={setImmediate}
                  showLabel
                />
              </div>
            </Tooltip>
            <div className="scheduler-recurrence">
              <DialogFormGrid>
                {!immediate && !calendar && (
                  <Input
                    label={t("First run", "首次执行时间")}
                    type="datetime-local"
                    value={at}
                    onChange={setAt}
                  />
                )}
                <Combobox
                  size="small"
                  label={t("Repeat", "重复")}
                  value={repeatMode}
                  onValueChange={setRepeatMode}
                  options={[
                    ["once", t("Once", "不重复")],
                    ["interval", t("Interval", "间隔")],
                    ["daily", t("Daily", "每天")],
                    ["weekdays", t("Weekdays", "工作日")],
                    ["weekly", t("Weekly", "每周")],
                    ["custom", t("Custom", "自定义")],
                  ].map(([value, label]) => ({ value: value!, label: label! }))}
                />
                {repeatMode === "interval" && (
                  <Input
                    label={t("Interval", "重复间隔")}
                    type="number"
                    min={1}
                    max={525600}
                    value={minutes}
                    onChange={setMinutes}
                    unit={t("minutes", "分钟")}
                  />
                )}
                {calendar && (
                  <Input
                    label={t("Time", "时间")}
                    type="time"
                    value={time}
                    onChange={setTime}
                    hint={timezone}
                  />
                )}
              </DialogFormGrid>
              {repeatMode === "custom" && !advanced && (
                <div className="scheduler-custom-period">
                  <Input
                    label={t("Every", "每隔")}
                    type="number"
                    min={1}
                    max={365}
                    value={every}
                    onChange={setEvery}
                  />
                  <Combobox
                    size="small"
                    label={t("Unit", "单位")}
                    value={unit}
                    onValueChange={(value) => setUnit(value as typeof unit)}
                    options={[
                      { value: "day", label: t("Days", "天") },
                      { value: "week", label: t("Weeks", "周") },
                      { value: "month", label: t("Months", "月") },
                    ]}
                  />
                </div>
              )}
              {(repeatMode === "weekly" ||
                (repeatMode === "custom" && unit === "week" && !advanced)) && (
                <div
                  className="scheduler-weekdays"
                  role="group"
                  aria-label={t("Run weekdays", "执行星期")}
                >
                  {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                    <Button
                      size="small"
                      variant={days.includes(day) ? "secondary" : "quiet"}
                      key={day}
                      type="button"
                      aria-pressed={days.includes(day)}
                      onClick={() =>
                        setDays((current) =>
                          current.includes(day)
                            ? current.filter((item) => item !== day)
                            : [...current, day],
                        )
                      }
                    >
                      {zh
                        ? ["日", "一", "二", "三", "四", "五", "六"][day]
                        : ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"][day]}
                    </Button>
                  ))}
                </div>
              )}
              {repeatMode === "custom" && (
                <>
                  <Switch
                    label={t("Advanced RRULE", "高级 RRULE")}
                    checked={advanced}
                    onCheckedChange={setAdvanced}
                    showLabel
                  />
                  {advanced && (
                    <Input
                      label="RRULE"
                      value={rrule}
                      onChange={setRrule}
                      hint={t(
                        "Example: FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0 (overrides time)",
                        "如 FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0（高级规则优先于时间）",
                      )}
                    />
                  )}
                </>
              )}
            </div>
          </div>
        </DialogSection>
        <DialogSection title={t("Execution", "执行配置")}>
          <div className="scheduler-form-fields">
            <DialogFormGrid>
              <Combobox
                size="small"
                label={t("Project", "归属项目")}
                value={projectId}
                onValueChange={setProjectId}
                options={[
                  {
                    value: "independent",
                    label: t("Work without a project", "不在项目中工作"),
                  },
                  ...(data?.projects ?? []).map((item) => ({
                    value: item.id,
                    label: item.name,
                  })),
                ]}
              />
              <Combobox
                size="small"
                label={t("Model", "执行模型")}
                value={choice?.key ?? ""}
                onValueChange={setModelChoice}
                options={choices.map((item) => ({
                  value: item.key,
                  label: item.name,
                  ...(item.lifecycle
                    ? {
                        description:
                          item.lifecycle.state === "retired"
                            ? t("Retired", "已退役")
                            : item.lifecycle.state === "retirement-due"
                              ? t("Retirement date reached", "已到退役日")
                              : t(
                                  `Retires ${item.lifecycle.retirementDate}`,
                                  `计划于 ${item.lifecycle.retirementDate} 退役`,
                                ),
                        disabled: item.lifecycle.state === "retired",
                      }
                    : {}),
                }))}
              />
            </DialogFormGrid>
            <DialogFormGrid>
              <Combobox
                size="small"
                label={t("Reasoning effort", "思考强度")}
                value={reasoningEffort}
                onValueChange={(value) =>
                  setReasoningEffort(value as typeof reasoningEffort)
                }
                options={efforts.map((value) => ({
                  value,
                  label: zh
                    ? ((
                        {
                          none: "无",
                          minimal: "最小",
                          low: "低",
                          medium: "中",
                          high: "高",
                          xhigh: "极高",
                        } as Record<string, string>
                      )[value] ?? value)
                    : value,
                }))}
              />
              <Tooltip
                content={
                  newConversationEachRun
                    ? t(
                        "Fresh context each run; a new directory too when no project is selected.",
                        "每次从新上下文执行；不指定项目时也创建新目录。",
                      )
                    : t(
                        "Creates a dedicated conversation on the first run and reuses it afterwards.",
                        "首次创建任务专属对话，后续复用其历史与目录。",
                      )
                }
              >
                <div className="scheduler-conversation-mode">
                  <Switch
                    label={t(
                      "Start a new conversation each time",
                      "每次启用新对话",
                    )}
                    checked={newConversationEachRun}
                    onCheckedChange={setNewConversationEachRun}
                    showLabel
                  />
                </div>
              </Tooltip>
            </DialogFormGrid>
          </div>
        </DialogSection>
        {!choices.length && (
          <p className="scheduler-muted">
            {t(
              "Configure an enabled model in Settings; no existing conversation is required.",
              "请先在设置中配置可用模型，无需提前创建对话。",
            )}
          </p>
        )}
        {(validation || error) && (
          <p className="scheduler-error" role="alert">
            {validation || error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
