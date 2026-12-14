import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Project } from "@yomni/contracts";
import {
  resourceWorkspaceKey,
  type ResourceProcessUsage,
  type ResourceUsageSnapshot,
} from "@yomni/contracts/resource-usage";
import type { WorkspaceStorageUsage } from "@yomni/contracts/storage-usage";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { createFrontendServiceHandle } from "@yomni/plugin-sdk/frontend-services";
import {
  Button,
  Dialog,
  IconButton,
  PopoverMorph,
  StatusBarButton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
} from "@yomni/ui";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Bot,
  ChevronRight,
  Cpu,
  Gauge,
  Layers,
  RefreshCw,
  Settings,
  SquareTerminal,
  X,
} from "@yomni/ui/icons";
import { formatBytes } from "./StorageSettings";
import "./resource-manager.css";

const namespace = "yomni-resource-manager";
const translations = {
  "Resource Manager": "资源管理器",
  Resources: "资源",
  Name: "名称",
  "Local terminals": "本机终端",
  "No local terminals reported.": "暂无可查看的本机终端。",
  CPU: "CPU",
  Memory: "内存",
  "Working set (WS)": "工作集（WS）",
  "Memory trend": "内存趋势",
  "Measured memory": "已测量内存",
  Application: "应用",
  Yomni: "Yomni",
  Terminal: "终端",
  Agent: "Agent",
  Process: "进程",
  Independent: "独立工作区",
  "Other projects": "其他项目",
  Remote: "远程",
  Refresh: "刷新",
  "Sampling resources…": "正在采样…",
  "Could not sample resources. Refresh to retry.":
    "无法读取资源用量，请刷新重试。",
  "Open conversation": "打开会话",
  "Open terminal": "打开终端",
  "Close terminal": "关闭终端",
  "Close this terminal?": "关闭此终端？",
  "Closing this terminal stops processes running in it.":
    "关闭终端会停止其中运行的进程。",
  Cancel: "取消",
  "Storage settings": "存储设置",
  "Workspace storage": "工作区存储",
  Scan: "扫描",
  Rescan: "重扫",
  "Cancel scan": "取消扫描",
  "Measuring storage…": "正在统计存储…",
  "Storage measurement unavailable": "存储用量暂不可用",
  "Could not open the resource. Select its project and try again.":
    "无法打开资源，请切换到它所属的项目后重试。",
};
type Copy = keyof typeof translations;
type Metric = "cpuPercent" | "memoryBytes";
type SortField = Metric | "name";
type ResourceSort = { field: SortField; direction: "ascending" | "descending" };
type Measurements = Partial<Record<Metric, number | undefined>>;
type PanelActions = { select(): void; close(): void };
type Props = {
  projectId?: string;
  onOpenSettings(section: string): void;
  onOpenConversation?(sessionId: string, projectId?: string): Promise<boolean>;
  getPanelActions?(target: {
    id: string;
    resource?: string | undefined;
    projectId?: string | undefined;
    sessionId?: string | undefined;
  }): PanelActions | undefined;
};

function compareResource(
  a: Measurements & { label: string },
  b: Measurements & { label: string },
  sort: ResourceSort,
  names: Intl.Collator,
) {
  const byName = names.compare(a.label, b.label);
  const direction = sort.direction === "ascending" ? 1 : -1;
  if (sort.field === "name") return byName * direction;
  const left = a[sort.field];
  const right = b[sort.field];
  if (left === undefined) return right === undefined ? byName : 1;
  if (right === undefined) return -1;
  return (left - right) * direction || byName;
}

function processGroups(
  rows: readonly ResourceProcessUsage[],
  projects: readonly Project[],
  text: (name: Copy) => string,
  sort: ResourceSort,
  names: Intl.Collator,
) {
  const groups = new Map<
    string,
    { key: string; label: string; rows: ResourceProcessUsage[] }
  >();
  const projectsById = new Map(
    projects.map((project) => [project.id, project]),
  );
  for (const row of rows) {
    const project = row.projectId ? projectsById.get(row.projectId) : undefined;
    const base = row.workspacePath
      ?.split(/[\\/]+/)
      .filter(Boolean)
      .at(-1);
    const location =
      project?.name ?? text(row.projectId ? "Other projects" : "Independent");
    const label =
      base && row.workspacePath !== project?.path
        ? `${location} / ${base}`
        : location;
    const key = resourceWorkspaceKey(row);
    const group = groups.get(key) ?? { key, label, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return Array.from(groups.values(), (group) => ({
    ...group,
    cpuPercent: sumMeasured(group.rows, "cpuPercent"),
    memoryBytes: sumMeasured(group.rows, "memoryBytes"),
    rows: group.rows
      .map((row) => ({ ...row, label: row.label ?? text(kinds[row.kind]) }))
      .sort((a, b) => compareResource(a, b, sort, names)),
  })).sort((a, b) => compareResource(a, b, sort, names));
}

function sumMeasured(rows: readonly ResourceProcessUsage[], field: Metric) {
  let total: number | undefined;
  for (const row of rows) {
    const value = row[field];
    if (value !== undefined) total = (total ?? 0) + value;
  }
  return total;
}

const kinds = {
  application: "Application",
  agent: "Agent",
  terminal: "Terminal",
  process: "Process",
} as const;
const memoryCategories = { ...kinds, application: "Yomni" } as const;
const kindIcons = {
  application: Layers,
  terminal: SquareTerminal,
  agent: Bot,
  process: Cpu,
};

function MemoryTrend({
  samples,
  label,
}: {
  samples?: readonly number[] | undefined;
  label: string;
}) {
  if (!samples || samples.length < 2)
    return <span className="yomni-resource-trend" aria-hidden />;
  const width = 48;
  const height = 14;
  const inset = 1;
  const low = Math.min(...samples);
  const range = Math.max(...samples) - low;
  const points = samples.map((value, index) => {
    const x = inset + (index / (samples.length - 1)) * (width - 2 * inset);
    const y = range
      ? height - inset - ((value - low) / range) * (height - 2 * inset)
      : height / 2;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  return (
    <Tooltip content={label}>
      <span className="yomni-resource-trend">
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
          <polyline points={points.join(" ")} />
        </svg>
      </span>
    </Tooltip>
  );
}

export function ResourceManagerStatus({
  projectId,
  onOpenSettings,
  onOpenConversation,
  getPanelActions,
}: Props) {
  const { i18n } = useTranslation(namespace);
  if (!i18n.hasResourceBundle("zh", namespace))
    i18n.addResourceBundle("zh", namespace, translations);
  const text = (source: Copy) =>
    i18n.t(source, { ns: namespace, defaultValue: source });
  const { services: transport } = useApplicationPlatform();
  const services = useApplicationServices();
  const resources = useMemo(
    () => createFrontendServiceHandle(transport, "resourceUsage"),
    [transport],
  );
  const storageUsage = useMemo(
    () => createFrontendServiceHandle(transport, "storageUsage"),
    [transport],
  );
  const heading = useId();
  const dialog = useRef<HTMLElement>(null);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<ResourceUsageSnapshot>();
  const [projects, setProjects] = useState<readonly Project[]>([]);
  const [storage, setStorage] = useState<{
    project: string;
    usage: WorkspaceStorageUsage;
  }>();
  const [measureProject, setMeasureProject] = useState<string>();
  const [sort, setSort] = useState<ResourceSort>({
    field: "memoryBytes",
    direction: "descending",
  });
  const [tab, setTab] = useState("resources");
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [navigationFailed, setNavigationFailed] = useState(false);
  const [closing, setClosing] = useState<PanelActions>();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let reading = false;
    const read = async () => {
      if (reading || document.hidden || signal.aborted) return;
      reading = true;
      setBusy(true);
      try {
        const sample = (await resources.call(
          "snapshot",
          {},
          { signal },
        )) as ResourceUsageSnapshot;
        if (!signal.aborted) {
          setSnapshot(sample);
          setFailed(false);
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        reading = false;
        if (!signal.aborted) {
          setBusy(false);
          timer = setTimeout(() => void read(), 3000);
        }
      }
    };
    const resume = () => {
      clearTimeout(timer);
      if (!document.hidden) void read();
    };
    void read();
    document.addEventListener("visibilitychange", resume);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [open, refresh, resources]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    void services.projects
      .list({ signal })
      .then((value) => {
        if (!signal.aborted) setProjects(value.items);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [open, services]);

  useEffect(() => {
    if (!open || !projectId || measureProject !== projectId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void storageUsage
      .call("workspaceUsage", { projectId }, { signal, timeoutMs: 120000 })
      .then((value) => {
        if (!signal.aborted)
          setStorage({
            project: projectId,
            usage: value as WorkspaceStorageUsage,
          });
      })
      .catch(() => {
        if (!signal.aborted)
          setStorage({ project: projectId, usage: { unavailable: true } });
      })
      .finally(() => {
        if (!signal.aborted) setMeasureProject(undefined);
      });
    return () => controller.abort();
  }, [measureProject, open, projectId, storageUsage]);

  const number = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1,
  });
  const names = new Intl.Collator(i18n.language, { numeric: true });
  const cpu = (value?: number) =>
    value === undefined ? "—" : `${number.format(value)}%`;
  const memory = (value?: number) =>
    value === undefined ? "—" : formatBytes(value, i18n.language);
  const memoryTotals = snapshot
    ? Object.entries(memoryCategories).flatMap(([kind, label]) => {
        const rows = snapshot.processes.filter((row) => row.kind === kind);
        if (kind !== "application" && rows.length === 0) return [];
        const bytes =
          kind === "application"
            ? snapshot.application.memoryBytes
            : sumMeasured(rows, "memoryBytes");
        return [{ kind, label, bytes }];
      })
    : [];
  const totalMemory = memoryTotals.reduce<number | undefined>(
    (sum, { bytes }) => (bytes === undefined ? sum : (sum ?? 0) + bytes),
    undefined,
  );
  const changeOpen = (next: boolean) => {
    // The popover retains the panel while its exit animation finishes.
    const surface = dialog.current?.closest<HTMLElement>("[popover]");
    if (surface) {
      if (!next && surface.contains(surface.ownerDocument.activeElement)) {
        anchor?.focus({ preventScroll: true });
      }
      surface.inert = !next;
      surface.setAttribute("aria-hidden", String(!next));
    }
    if (next) setNavigationFailed(false);
    else {
      setBusy(false);
      setMeasureProject(undefined);
    }
    setOpen(next);
  };
  const renderTrend = (samples?: readonly number[]) => (
    <MemoryTrend
      samples={samples}
      label={
        samples && samples.length >= 2
          ? `${text("Memory trend")} · ${memory(samples[0])} → ${memory(samples.at(-1))}`
          : text("Memory trend")
      }
    />
  );
  const renderRow = (row: ResourceProcessUsage) => {
    const title = row.label ?? text(kinds[row.kind]);
    const Icon = kindIcons[row.kind];
    const panel = row.terminalPanelId
      ? getPanelActions?.({
          id: row.terminalPanelId,
          resource: row.terminalPanelResource,
          projectId: row.terminalPanelProjectId,
          sessionId: row.terminalPanelSessionId,
        })
      : undefined;
    const canOpen = panel || (row.sessionId && onOpenConversation);
    return (
      <tr key={row.id} className="yomni-resource-process">
        <th scope="row">
          <div className="yomni-resource-entry">
            <div className="yomni-resource-name">
              <Icon size={13} aria-hidden />
              <span>{title}</span>
              {row.remote && <small>{text("Remote")}</small>}
            </div>
            {canOpen && (
              <div className="yomni-resource-actions">
                <IconButton
                  variant="ghost"
                  size="icon"
                  title={text(panel ? "Open terminal" : "Open conversation")}
                  aria-label={text(
                    panel ? "Open terminal" : "Open conversation",
                  )}
                  onClick={async () => {
                    if (panel) {
                      changeOpen(false);
                      panel.select();
                    } else if (row.sessionId && onOpenConversation) {
                      const found = await onOpenConversation(
                        row.sessionId,
                        row.projectId,
                      ).catch(() => false);
                      if (found) changeOpen(false);
                      else setNavigationFailed(true);
                    }
                  }}
                >
                  <ArrowUpRight size={13} aria-hidden />
                </IconButton>
                {panel && (
                  <IconButton
                    variant="ghost"
                    size="icon"
                    title={text("Close terminal")}
                    aria-label={text("Close terminal")}
                    onClick={() => {
                      changeOpen(false);
                      setClosing(panel);
                    }}
                  >
                    <X size={13} aria-hidden />
                  </IconButton>
                )}
              </div>
            )}
            {row.kind === "application" &&
              renderTrend(snapshot?.history?.application)}
          </div>
        </th>
        <td>{cpu(row.cpuPercent)}</td>
        <td>{memory(row.memoryBytes)}</td>
      </tr>
    );
  };
  const sortHeader = (field: SortField, label: Copy) => {
    const direction = sort.field === field ? sort.direction : undefined;
    const Indicator = direction === "ascending" ? ArrowUp : ArrowDown;
    const button = (
      <Button
        className="yomni-resource-sort"
        variant="ghost"
        size="small"
        onClick={() =>
          setSort({
            field,
            direction: direction
              ? direction === "ascending"
                ? "descending"
                : "ascending"
              : field === "name"
                ? "ascending"
                : "descending",
          })
        }
      >
        {text(label)}
        <Indicator size={11} aria-hidden />
      </Button>
    );
    return (
      <th scope="col" aria-sort={direction}>
        {field === "memoryBytes" && snapshot?.memoryMetric === "working-set" ? (
          <Tooltip content={text("Working set (WS)")}>{button}</Tooltip>
        ) : (
          button
        )}
      </th>
    );
  };
  const disk = storage?.project === projectId ? storage?.usage : undefined;
  const measured = disk && "bytes" in disk;
  const measuring = !!projectId && measureProject === projectId;
  const localTerminals = snapshot?.processes.filter(
    (row) => row.kind === "terminal" && !row.remote,
  );
  const workspaceHistory = new Map(
    snapshot?.history?.workspaces.map((entry) => [
      resourceWorkspaceKey(entry),
      entry.memoryBytes,
    ]),
  );
  const renderTable = (
    rows: readonly ResourceProcessUsage[],
    application?: ResourceProcessUsage,
  ) => (
    <div className="yomni-resource-rows">
      <table aria-label={text(application ? "Resources" : "Local terminals")}>
        <thead>
          <tr>
            {sortHeader("name", "Name")}
            {sortHeader("cpuPercent", "CPU")}
            {sortHeader("memoryBytes", "Memory")}
          </tr>
        </thead>
        {processGroups(rows, projects, text, sort, names).map((group) => {
          const expanded = !collapsedGroups.has(group.key);
          return (
            <tbody key={group.key} className="yomni-resource-workspace">
              <tr className="yomni-resource-group">
                <th scope="rowgroup">
                  <div className="yomni-resource-entry">
                    <Button
                      className="yomni-resource-disclosure"
                      variant="ghost"
                      size="small"
                      aria-expanded={expanded}
                      onClick={() => {
                        setCollapsedGroups((previous) => {
                          const next = new Set(previous);
                          if (next.has(group.key)) next.delete(group.key);
                          else next.add(group.key);
                          return next;
                        });
                      }}
                    >
                      <ChevronRight size={13} aria-hidden />
                      <span>{group.label}</span>
                    </Button>
                    {application &&
                      renderTrend(workspaceHistory.get(group.key))}
                  </div>
                </th>
                <td>{cpu(group.cpuPercent)}</td>
                <td>{memory(group.memoryBytes)}</td>
              </tr>
              {expanded && group.rows.map(renderRow)}
            </tbody>
          );
        })}
        {application && (
          <tbody className="yomni-resource-application">
            {renderRow(application)}
          </tbody>
        )}
      </table>
    </div>
  );

  return (
    <>
      <StatusBarButton
        ref={setAnchor}
        label={text("Resource Manager")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? heading : undefined}
        onClick={() => changeOpen(!open)}
      >
        <Gauge size={14} aria-hidden />
      </StatusBarButton>
      <PopoverMorph
        open={open}
        onOpenChange={changeOpen}
        anchor={anchor}
        placement="above-end"
        className="yomni-resource-manager yomni-status-bar-surface"
      >
        <section
          ref={dialog}
          id={heading}
          role="dialog"
          aria-labelledby={`${heading}-label`}
        >
          <header>
            <h2 id={`${heading}-label`}>{text("Resource Manager")}</h2>
            <IconButton
              variant="ghost"
              size="icon"
              title={text("Refresh")}
              aria-label={text("Refresh")}
              onClick={() => setRefresh((value) => value + 1)}
              aria-busy={busy || undefined}
              disabled={busy}
            >
              <RefreshCw size={13} className="yomni-refresh-icon" aria-hidden />
            </IconButton>
          </header>
          {failed && (
            <p role="status">
              {text("Could not sample resources. Refresh to retry.")}
            </p>
          )}
          {navigationFailed && (
            <p role="alert">
              {text(
                "Could not open the resource. Select its project and try again.",
              )}
            </p>
          )}
          {!snapshot && !failed && (
            <p role="status">{text("Sampling resources…")}</p>
          )}
          <Tabs
            value={tab}
            onValueChange={setTab}
            variant="underline"
            size="small"
            className="yomni-resource-tabs"
          >
            <TabsList
              aria-label={text("Resource Manager")}
              wrapperClassName="yomni-resource-tab-list"
            >
              <TabsTrigger value="resources">{text("Resources")}</TabsTrigger>
              <TabsTrigger
                value="terminals"
                {...(localTerminals ? { count: localTerminals.length } : {})}
              >
                {text("Local terminals")}
              </TabsTrigger>
            </TabsList>
            <TabsContent className="yomni-resource-view" value="resources">
              {snapshot && tab === "resources" && (
                <>
                  <div
                    className="yomni-resource-memory"
                    role="group"
                    aria-label={text("Measured memory")}
                  >
                    <div className="yomni-resource-total">
                      <div className="yomni-resource-chart" aria-hidden>
                        {totalMemory && memoryTotals.length > 1 ? (
                          <svg viewBox="0 0 44 44">
                            {memoryTotals.map(({ kind, bytes }, index) => {
                              const offset = memoryTotals
                                .slice(0, index)
                                .reduce(
                                  (sum, row) => sum + (row.bytes ?? 0),
                                  0,
                                );
                              const share = (100 * (bytes ?? 0)) / totalMemory;
                              return (
                                share > 0 && (
                                  <circle
                                    key={kind}
                                    data-kind={kind}
                                    cx="22"
                                    cy="22"
                                    r="19"
                                    pathLength="100"
                                    strokeDasharray={share + " 100"}
                                    strokeDashoffset={
                                      (-100 * offset) / totalMemory
                                    }
                                  />
                                )
                              );
                            })}
                          </svg>
                        ) : null}
                        <Layers size={17} />
                      </div>
                      <div>
                        <span>{text("Measured memory")}</span>
                        <strong>{memory(totalMemory)}</strong>
                      </div>
                    </div>
                    <dl>
                      {memoryTotals.length === 1 ? (
                        <div>
                          <dt>{text("CPU")}</dt>
                          <dd>{cpu(snapshot.application.cpuPercent)}</dd>
                        </div>
                      ) : (
                        memoryTotals.map(({ kind, label, bytes }) => (
                          <div key={kind} data-kind={kind}>
                            <dt>{text(label)}</dt>
                            <dd
                              data-unmeasured={bytes === undefined || undefined}
                            >
                              {memory(bytes)}
                            </dd>
                          </div>
                        ))
                      )}
                    </dl>
                  </div>
                  {renderTable(snapshot.processes, snapshot.application)}
                </>
              )}
              <footer>
                <div className="yomni-resource-storage" role="status">
                  {measuring ? (
                    text("Measuring storage…")
                  ) : measured ? (
                    <Tooltip
                      content={new Intl.DateTimeFormat(i18n.language, {
                        dateStyle: "short",
                        timeStyle: "short",
                      }).format(disk.measuredAt)}
                    >
                      <span>
                        {text("Workspace storage")}{" "}
                        <strong>{memory(disk.bytes)}</strong>
                      </span>
                    </Tooltip>
                  ) : (
                    text(
                      disk
                        ? "Storage measurement unavailable"
                        : "Workspace storage",
                    )
                  )}
                </div>
                <div className="yomni-resource-storage-actions">
                  {projectId && (
                    <Button
                      className="yomni-resource-scan"
                      size="small"
                      variant={measuring ? "ghost" : "secondary"}
                      onClick={() =>
                        setMeasureProject(measuring ? undefined : projectId)
                      }
                    >
                      {text(
                        measuring
                          ? "Cancel scan"
                          : measured
                            ? "Rescan"
                            : "Scan",
                      )}
                    </Button>
                  )}
                  <IconButton
                    size="icon"
                    variant="ghost"
                    title={text("Storage settings")}
                    aria-label={text("Storage settings")}
                    onClick={() => {
                      changeOpen(false);
                      onOpenSettings("storage");
                    }}
                  >
                    <Settings size={14} aria-hidden />
                  </IconButton>
                </div>
              </footer>
            </TabsContent>
            <TabsContent className="yomni-resource-view" value="terminals">
              {tab === "terminals" &&
                localTerminals &&
                (localTerminals.length ? (
                  renderTable(localTerminals)
                ) : (
                  <p role="status">{text("No local terminals reported.")}</p>
                ))}
            </TabsContent>
          </Tabs>
        </section>
      </PopoverMorph>
      <Dialog
        open={!!closing}
        onOpenChange={(next) => {
          if (!next) setClosing(undefined);
        }}
        title={text("Close this terminal?")}
        size="compact"
        footer={
          <>
            <Button variant="ghost" onClick={() => setClosing(undefined)}>
              {text("Cancel")}
            </Button>
            <Button
              onClick={() => {
                closing?.close();
                setClosing(undefined);
                setRefresh((value) => value + 1);
              }}
            >
              {text("Close terminal")}
            </Button>
          </>
        }
      >
        <p>{text("Closing this terminal stops processes running in it.")}</p>
      </Dialog>
    </>
  );
}
