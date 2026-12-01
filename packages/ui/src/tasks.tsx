"use client";
import { useState, type CSSProperties } from "react";
import { Popover } from "radix-ui";
import {
  ChevronDown,
  ChevronRight,
  CheckCircle2 as CircleCheck,
  AlertCircle as CircleAlert,
  Clock,
  ListTodo,
  LoaderCircle,
  Ellipsis as MoreHorizontal,
  X,
} from "./icons.js";
import { Button, IconButton, Select } from "./primitives.js";
import { Tooltip } from "./tooltip.js";
import { cx, UiProvider, useUi } from "./provider.js";
import { focusPopoverSurface } from "./popover-focus.js";
import { StatusBarButton } from "./status-bar.js";
import { tasksCopy, taskStatuses } from "./tasks-copy.js";

export interface ProgressProps {
  completed: number;
  total?: number;
  unit?: string;
  message?: string;
}
export function taskProgress(progress?: ProgressProps) {
  if (!progress) return undefined;
  const completed = Number.isFinite(progress.completed)
    ? Math.max(0, progress.completed)
    : 0;
  const total = progress.total;
  const known =
    Number.isFinite(progress.completed) &&
    progress.completed >= 0 &&
    total !== undefined &&
    Number.isFinite(total) &&
    total > 0;
  return {
    completed,
    total: known ? total : undefined,
    percent: known ? Math.min(100, (completed / total) * 100) : undefined,
  };
}
function amount(value: number, unit?: string) {
  if (unit === "bytes" || unit === "B") {
    const index = Math.min(
      3,
      Math.floor(Math.log(Math.max(1, value)) / Math.log(1024)),
    );
    return `${(value / 1024 ** index).toLocaleString("en-US", { maximumFractionDigits: index ? 1 : 0 })} ${["B", "KB", "MB", "GB"][index]}`;
  }
  return `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })}${unit ? ` ${unit}` : ""}`;
}
export function Progress(props: ProgressProps) {
  const { locale } = useUi();
  const value = taskProgress(props)!;
  return (
    <div className="yomni-progress">
      <progress
        aria-label={props.message || tasksCopy[locale].progress}
        {...(value.percent === undefined
          ? {}
          : { value: value.percent, max: 100 })}
      />
      <div className="yomni-progress-caption">
        <span>{props.message}</span>
        <span>
          {(props.unit || value.completed > 0 || value.total !== undefined) && (
            <>
              {amount(value.completed, props.unit)}
              {value.total === undefined
                ? ""
                : ` / ${amount(value.total, props.unit)}`}
              {value.percent === undefined
                ? ""
                : ` · ${Math.floor(value.percent)}%`}
            </>
          )}
        </span>
      </div>
    </div>
  );
}
export interface TaskCardData {
  resultAvailable?: boolean;
  cancellable?: boolean;
  id: string;
  owner: string;
  title: string;
  status: string;
  binding: { projectId?: string | undefined; sessionId?: string | undefined };
  sourceLabel?: string | undefined;
  projectLabel?: string | undefined;
  sessionLabel?: string | undefined;
  startedAt?: number;
  endedAt?: number;
  progress?: ProgressProps;
  error?: { message: string };
}
const active = (task: TaskCardData) =>
  ["queued", "running", "cancelling"].includes(task.status);
type TaskActions = {
  onCancel: (id: string) => void;
  onDismiss?: ((id: string) => void) | undefined;
  onResult?: ((id: string) => Promise<unknown>) | undefined;
};
export function TaskCard({
  task,
  onCancel,
  onDismiss,
  onResult,
}: {
  task: TaskCardData;
  onCancel?: () => void;
  onDismiss?: (() => void) | undefined;
  onResult?: (() => Promise<unknown>) | undefined;
}) {
  const { locale } = useUi();
  const copy = tasksCopy[locale];
  const labels = taskStatuses[locale];
  const [expanded, setExpanded] = useState(false),
    [result, setResult] = useState<string>(),
    [loading, setLoading] = useState(false);
  const load = async () => {
    if (!onResult) return;
    setLoading(true);
    try {
      const text = JSON.stringify(await onResult(), null, 2) ?? copy.noResult;
      setResult(
        text.length > 20000
          ? text.slice(0, 20000) + "\n" + copy.longResult
          : text,
      );
    } catch {
      setResult(copy.resultError);
    } finally {
      setLoading(false);
    }
  };
  const Icon =
    task.status === "failed"
      ? CircleAlert
      : task.status === "succeeded"
        ? CircleCheck
        : task.status === "queued"
          ? Clock
          : active(task)
            ? LoaderCircle
            : ListTodo;
  return (
    <article className={cx("yomni-task-card", `yomni-task-${task.status}`)}>
      <div className="yomni-task-main">
        <Icon
          size={15}
          className={
            task.status === "running" || task.status === "cancelling"
              ? "yomni-spin"
              : ""
          }
          aria-hidden="true"
        />
        <div className="yomni-task-copy">
          <button
            className="yomni-task-title"
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {task.title}
          </button>
          <div className="yomni-task-meta">
            <span>{task.sourceLabel || copy.title}</span>
            <span>{labels[task.status] || copy.inProgress}</span>
          </div>
        </div>
        {active(task) ? (
          <Tooltip
            content={task.status === "cancelling" ? labels.cancelling : copy.cancel}
          >
            <IconButton
              size="icon"
              variant="ghost"
              aria-label={copy.cancelNamed(task.title)}
              disabled={
                task.status === "cancelling" ||
                task.cancellable === false ||
                !onCancel
              }
              onClick={onCancel}
            >
              <X size={14} />
            </IconButton>
          </Tooltip>
        ) : onDismiss ? (
          <Tooltip content={copy.remove}>
            <IconButton
              size="icon"
              variant="ghost"
              aria-label={copy.removeNamed(task.title)}
              onClick={onDismiss}
            >
              <X size={14} />
            </IconButton>
          </Tooltip>
        ) : null}
      </div>
      {task.progress && active(task) && <Progress {...task.progress} />}
      {task.status === "failed" && (
        <p className="yomni-task-error" role="alert">
          {copy.taskFailed}
        </p>
      )}
      {expanded && (
        <div className="yomni-task-detail">
          {[task.projectLabel, task.sessionLabel].filter(Boolean).length >
            0 && (
            <p>
              {[task.projectLabel, task.sessionLabel]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          {task.startedAt && (
            <p>
              {new Date(task.startedAt).toLocaleTimeString(locale, {
                hour: "2-digit",
                minute: "2-digit",
              })}
              {task.endedAt
                ? copy.elapsed(Math.max(0, Math.round((task.endedAt - task.startedAt) / 1000)))
                : copy.started}
            </p>
          )}
          {task.resultAvailable && onResult && (
            <Button
              size="small"
              variant="quiet"
              loading={loading}
              onClick={() => void load()}
            >
              {copy.showResult}
            </Button>
          )}
          {result !== undefined && (
            <pre className="yomni-task-result">{result}</pre>
          )}
        </div>
      )}
    </article>
  );
}
export function TaskList({
  tasks,
  onCancel,
  onDismiss,
  onResult,
}: { tasks: readonly TaskCardData[] } & TaskActions) {
  const copy = tasksCopy[useUi().locale];
  const [page, setPage] = useState(0);
  const count = Math.max(1, Math.ceil(tasks.length / 20)),
    selected = Math.min(page, count - 1);
  return (
    <div className="yomni-task-list">
      {tasks.slice(selected * 20, selected * 20 + 20).map((task) => (
        <TaskCard
          key={task.id}
          task={task}
          onCancel={() => onCancel(task.id)}
          onDismiss={onDismiss ? () => onDismiss(task.id) : undefined}
          onResult={onResult ? () => onResult(task.id) : undefined}
        />
      ))}
      {count > 1 && (
        <nav aria-label={copy.pagination}>
          <Button
            size="small"
            variant="quiet"
            disabled={!selected}
            onClick={() => setPage(selected - 1)}
          >
            {copy.previousPage}
          </Button>
          <span>
            {selected + 1}/{count}
          </span>
          <Button
            size="small"
            variant="quiet"
            disabled={selected + 1 >= count}
            onClick={() => setPage(selected + 1)}
          >
            {copy.nextPage}
          </Button>
        </nav>
      )}
    </div>
  );
}
/** Shared task center; host supplies readable names and existing task operations only. */
function TaskCenterContent({
  tasks,
  onCancel,
  onDismiss,
  onResult,
  onOpenChange,
  className,
  error,
  placement = "sidebar",
}: {
  tasks: readonly TaskCardData[];
  onOpenChange?: (open: boolean) => void;
  className?: string;
  error?: string;
  placement?: "sidebar" | "status-bar";
} & TaskActions) {
  const { portal, locale } = useUi();
  const copy = tasksCopy[locale];
  const labels = taskStatuses[locale];
  const inStatusBar = placement === "status-bar";
  const [open, setOpen] = useState(false),
    [filters, setFilters] = useState(false),
    [history, setHistory] = useState(false),
    [project, setProject] = useState("all"),
    [session, setSession] = useState("all"),
    [owner, setOwner] = useState("all"),
    [status, setStatus] = useState("all");
  const running = tasks.filter(active),
    single =
      running.length === 1 ? taskProgress(running[0]?.progress) : undefined;
  const summary = running.length ? copy.running(running.length) : copy.noActive;
  const description =
    single?.percent === undefined
      ? summary
      : copy.activeProgress(summary, Math.floor(single.percent));
  const count = running.length > 9 ? "9+" : running.length;
  const filtered = tasks.filter(
    (t) =>
      (project === "all" || t.binding.projectId === project) &&
      (session === "all" || t.binding.sessionId === session) &&
      (owner === "all" || t.owner === owner) &&
      (status === "all" || t.status === status),
  );
  const current = filtered.filter((t) => active(t) || t.status === "failed"),
    finished = filtered.filter((t) => !active(t) && t.status !== "failed");
  const actions: TaskActions = { onCancel, onDismiss, onResult };
  const show = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  const options = (key: "owner" | "project" | "session") => [
    ...new Map(
      tasks
        .filter(
          (t) =>
            key === "owner" ||
            t.binding[key === "project" ? "projectId" : "sessionId"],
        )
        .map((t) => [
          key === "owner"
            ? t.owner
            : t.binding[key === "project" ? "projectId" : "sessionId"]!,
          {
            value:
              key === "owner"
                ? t.owner
                : t.binding[key === "project" ? "projectId" : "sessionId"]!,
            label:
              (key === "owner"
                ? t.sourceLabel
                : key === "project"
                  ? t.projectLabel
                  : t.sessionLabel) ||
              (key === "owner"
                ? copy.otherSource
                : key === "project"
                  ? copy.otherProject
                  : copy.otherSession),
          },
        ]),
    ).values(),
  ];
  return (
    <Popover.Root open={open} onOpenChange={show}>
      {inStatusBar ? (
        <Popover.Trigger asChild>
          <StatusBarButton
            label={copy.title}
            className={className}
            aria-description={description}
          >
            <ListTodo size={13} aria-hidden="true" />
            {running.length > 0 && <span aria-hidden="true">{count}</span>}
          </StatusBarButton>
        </Popover.Trigger>
      ) : (
        <Tooltip
          content={running.length ? `${copy.title} · ${summary}` : copy.title}
          side="right"
        >
          <Popover.Trigger asChild>
            <button
              type="button"
              className={cx("yomni-task-center-trigger", className)}
              aria-label={copy.title}
              aria-description={description}
            >
              <ListTodo size={18} aria-hidden="true" />
              {single?.percent !== undefined && (
                <svg
                  className="yomni-task-center-ring"
                  viewBox="0 0 36 36"
                  aria-hidden="true"
                >
                  <circle
                    cx="18"
                    cy="18"
                    r="16"
                    pathLength="100"
                    strokeDasharray={`${single.percent} 100`}
                  />
                </svg>
              )}
              {running.length > 0 && (
                <span className="yomni-task-count" aria-hidden="true">
                  {count}
                </span>
              )}
            </button>
          </Popover.Trigger>
        </Tooltip>
      )}
      <Popover.Portal container={portal}>
        <Popover.Content
          onOpenAutoFocus={focusPopoverSurface}
          className={cx(
            "yomni-task-center",
            inStatusBar && "yomni-status-bar-compact-card",
          )}
          side={inStatusBar ? "top" : "right"}
          align="end"
          sideOffset={inStatusBar ? 6 : 10}
          collisionPadding={12}
          aria-label={copy.title}
        >
          <header
            className={cx(
              "yomni-task-center-head",
              inStatusBar && "yomni-status-bar-card-header",
            )}
          >
            <strong>{copy.title}</strong>
            {(!inStatusBar || running.length > 0) && <span>{summary}</span>}
            <Tooltip content={copy.filter}>
              <IconButton
                variant="ghost"
                size="icon"
                aria-label={copy.filter}
                aria-expanded={filters}
                onClick={() => setFilters(!filters)}
              >
                <MoreHorizontal size={16} />
              </IconButton>
            </Tooltip>
            <Popover.Close asChild>
              <IconButton
                variant="ghost"
                size="icon"
                aria-label={copy.close}
                title={copy.close}
              >
                <X size={15} />
              </IconButton>
            </Popover.Close>
          </header>
          {filters && (
            <div className="yomni-task-filters">
              <Select
                label={copy.project}
                value={project}
                onValueChange={(v) => {
                  setProject(v);
                  setSession("all");
                }}
                options={[
                  { value: "all", label: copy.allProjects },
                  ...options("project"),
                ]}
              />
              <Select
                label={copy.session}
                value={session}
                onValueChange={setSession}
                options={[
                  { value: "all", label: copy.allSessions },
                  ...options("session"),
                ]}
              />
              <Select
                label={copy.source}
                value={owner}
                onValueChange={setOwner}
                options={[
                  { value: "all", label: copy.allSources },
                  ...options("owner"),
                ]}
              />
              <Select
                label={copy.status}
                value={status}
                onValueChange={(v) => {
                  setStatus(v);
                  setHistory(true);
                }}
                options={[
                  { value: "all", label: copy.allStatuses },
                  ...Object.entries(labels).map(([value, label]) => ({
                    value,
                    label,
                  })),
                ]}
              />
            </div>
          )}
          {error && (
            <p className="yomni-task-center-error" role="alert">
              {error}
            </p>
          )}
          <div className="yomni-task-center-scroll">
            <TaskList tasks={current} {...actions} />
            {!current.length && (!inStatusBar || !finished.length) && (
              <div className="yomni-task-empty">
                <CircleCheck size={inStatusBar ? 14 : 22} aria-hidden />
                <span>{tasks.length ? copy.noMatches : copy.empty}</span>
              </div>
            )}
            {finished.length > 0 && (
              <>
                <button
                  type="button"
                  className="yomni-task-history"
                  aria-expanded={history}
                  onClick={() => setHistory(!history)}
                >
                  {history ? (
                    <ChevronDown size={13} />
                  ) : (
                    <ChevronRight size={13} />
                  )}
                  {copy.history}<span>{finished.length}</span>
                </button>
                {history && <TaskList tasks={finished} {...actions} />}
              </>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Keep nested Select portals in the task center's layer without changing other menus. */
export function TaskCenter(props: Parameters<typeof TaskCenterContent>[0]) {
  const { portal } = useUi();
  return (
    <UiProvider
      inheritTheme
      portalContainer={portal ?? undefined}
      style={{ "--yomni-z-popup": 600, display: "contents" } as CSSProperties}
    >
      <TaskCenterContent {...props} />
    </UiProvider>
  );
}
