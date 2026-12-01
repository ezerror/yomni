import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Project } from "@yomni/contracts";
import type {
  ResourceProcessUsage,
  ResourceUsageSnapshot,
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
} from "@yomni/ui";
import {
  ArrowDown,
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
  Resource: "资源",
  CPU: "CPU",
  Memory: "内存",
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
  "Measuring storage…": "正在统计存储…",
  "Storage measurement unavailable": "存储用量暂不可用",
  "Could not open the resource. Select its project and try again.":
    "无法打开资源，请切换到它所属的项目后重试。",
};
type Copy = keyof typeof translations;
type Metric = "cpuPercent" | "memoryBytes";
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

function processGroups(
  rows: readonly ResourceProcessUsage[],
  projects: readonly Project[],
  text: (name: Copy) => string,
  metric: Metric,
) {
  const groups = new Map<
    string,
    { key: string; title: string; rows: ResourceProcessUsage[] }
  >();
  for (const row of rows) {
    const project = projects.find(({ id }) => id === row.projectId);
    const base = row.workspacePath
      ?.split(/[\\/]+/)
      .filter(Boolean)
      .at(-1);
    const location =
      project?.name ?? text(row.projectId ? "Other projects" : "Independent");
    const title =
      base && row.workspacePath !== project?.path
        ? `${location} / ${base}`
        : location;
    const key = JSON.stringify([row.projectId, row.workspacePath]);
    const group = groups.get(key) ?? { key, title, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  for (const group of groups.values())
    group.rows.sort((a, b) => (b[metric] ?? -1) - (a[metric] ?? -1));
  return [...groups.values()].sort((a, b) => a.title.localeCompare(b.title));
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
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<ResourceUsageSnapshot>();
  const [projects, setProjects] = useState<readonly Project[]>([]);
  const [storage, setStorage] = useState<{
    project: string;
    usage: WorkspaceStorageUsage;
  }>();
  const [measureProject, setMeasureProject] = useState<string>();
  const [metric, setMetric] = useState<Metric>("memoryBytes");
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
  const cpu = (value?: number) =>
    value === undefined ? "—" : `${number.format(value)}%`;
  const memory = (value?: number) =>
    value === undefined ? "—" : formatBytes(value, i18n.language);
  const memoryTotals = snapshot
    ? Object.entries(memoryCategories).flatMap(([kind, label]) => {
        const rows = snapshot.processes.filter((row) => row.kind === kind);
        if (kind === "process" && rows.length === 0) return [];
        const bytes =
          kind === "application"
            ? snapshot.application.memoryBytes
            : sumMeasured(rows, "memoryBytes");
        return [{ kind, label, bytes }];
      })
    : [];
  const totalMemory = memoryTotals.reduce(
    (total, { bytes }) => total + (bytes ?? 0),
    0,
  );
  const changeOpen = (next: boolean) => {
    if (next) setNavigationFailed(false);
    else {
      setBusy(false);
      setMeasureProject(undefined);
    }
    setOpen(next);
  };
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
          </div>
        </th>
        <td>{cpu(row.cpuPercent)}</td>
        <td>{memory(row.memoryBytes)}</td>
      </tr>
    );
  };
  const sortHeader = (field: Metric, label: Copy) => (
    <th scope="col" aria-sort={metric === field ? "descending" : undefined}>
      <Button
        className="yomni-resource-sort"
        variant="ghost"
        size="small"
        onClick={() => setMetric(field)}
      >
        <ArrowDown size={11} aria-hidden />
        {text(label)}
      </Button>
    </th>
  );
  const disk = storage?.project === projectId ? storage?.usage : undefined;
  const measured = disk && "bytes" in disk;
  const measuring = !!projectId && measureProject === projectId;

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
        className="yomni-resource-manager"
      >
        <section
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
          {snapshot && (
            <>
              <div
                className="yomni-resource-memory"
                role="group"
                aria-label={text("Measured memory")}
              >
                <dl>
                  {memoryTotals.map(({ kind, label, bytes }) => (
                    <div key={kind} data-kind={kind}>
                      <dt>{text(label)}</dt>
                      <dd data-unmeasured={bytes === undefined || undefined}>
                        {memory(bytes)}
                      </dd>
                    </div>
                  ))}
                </dl>
                <div className="yomni-resource-memory-bar" aria-hidden>
                  {memoryTotals.map(
                    ({ kind, bytes }) =>
                      !!bytes && (
                        <span
                          key={kind}
                          data-kind={kind}
                          style={{ flexGrow: bytes / totalMemory }}
                        />
                      ),
                  )}
                </div>
              </div>
              <div className="yomni-resource-rows">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{text("Resource")}</th>
                      {sortHeader("cpuPercent", "CPU")}
                      {sortHeader("memoryBytes", "Memory")}
                    </tr>
                  </thead>
                  <tbody>{renderRow(snapshot.application)}</tbody>
                  {processGroups(
                    snapshot.processes,
                    projects,
                    text,
                    metric,
                  ).map(({ key, title, rows }) => {
                    const expanded = !collapsedGroups.has(key);
                    return (
                      <tbody key={key} className="yomni-resource-workspace">
                        <tr className="yomni-resource-group">
                          <th scope="rowgroup">
                            <Button
                              className="yomni-resource-disclosure"
                              variant="ghost"
                              size="small"
                              aria-expanded={expanded}
                              onClick={() => {
                                setCollapsedGroups((previous) => {
                                  const next = new Set(previous);
                                  if (next.has(key)) next.delete(key);
                                  else next.add(key);
                                  return next;
                                });
                              }}
                            >
                              <ChevronRight size={13} aria-hidden />
                              <span>{title}</span>
                            </Button>
                          </th>
                          <td>{cpu(sumMeasured(rows, "cpuPercent"))}</td>
                          <td>{memory(sumMeasured(rows, "memoryBytes"))}</td>
                        </tr>
                        {expanded && rows.map(renderRow)}
                      </tbody>
                    );
                  })}
                </table>
              </div>
            </>
          )}
          <footer>
            <div className="yomni-resource-storage" role="status">
              {measuring ? (
                text("Measuring storage…")
              ) : measured ? (
                <>
                  {text("Workspace storage")}{" "}
                  <strong>{memory(disk.bytes)}</strong>
                </>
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
                  variant="secondary"
                  aria-busy={measuring || undefined}
                  disabled={measuring}
                  onClick={() => setMeasureProject(projectId)}
                >
                  {measuring && (
                    <RefreshCw
                      size={12}
                      className="yomni-refresh-icon"
                      aria-hidden
                    />
                  )}
                  {text(measured ? "Rescan" : "Scan")}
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
