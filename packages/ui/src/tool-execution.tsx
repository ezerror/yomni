"use client";
import { parseSkillResult } from "./skill-result.js";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AlertCircle,
  Braces,
  ChevronRight,
  LoaderCircle,
  Wrench,
  Search,
  Globe2,
  FileText,
  FilePenLine,
  SquareTerminal,
  ListTodo,
  MessageCircleQuestion,
} from "./icons.js";
import { cx } from "./provider.js";
import type { ExecutionStyle } from "./appearance.js";
import { isLiveTerminalReading, useExecutionStyle } from "./execution-style.js";
import { AgentDisclosure, useDisclosureVisibility } from "./agent-disclosure.js";
import { PierreFileIcon as FileTypeIcon } from "./files.js";
import { lineDiff } from "./line-diff.js";
import { filePathLabels } from "./file-path-labels.js";
import { Tooltip } from "./tooltip.js";
import { AgentConsoleResult } from "./agent-console-result.js";

export type ToolExecutionState =
  "pending" | "running" | "done" | "failed" | "interrupted";

export function resolveToolExecutionState<State extends ToolExecutionState>(
  name: string,
  state: State,
  output: unknown,
): State | "failed" | "interrupted" {
  if (
    name !== "terminal_execute" ||
    state !== "done" ||
    !output ||
    typeof output !== "object"
  )
    return state;
  const execution = output as Record<string, unknown>;
  if (execution.status === "cancelled") return "interrupted";
  if (
    ["timed_out", "output_limit", "failed"].includes(String(execution.status)) ||
    (typeof execution.exitCode === "number" && execution.exitCode !== 0)
  )
    return "failed";
  return state;
}
const ToolHeaderActions = createContext<HTMLDivElement | null>(null);
export function useToolHeaderActions() {
  return useContext(ToolHeaderActions);
}

const ToolSource = createContext<string | undefined>(undefined);
const ToolTerminalOutput = createContext<((output: string | undefined) => void) | undefined>(undefined);
const ToolFileDirectories = createContext<ReadonlyMap<string, string> | undefined>(undefined);

function toolFilePathKey(path: string) {
  const normalized = path.trim().replaceAll("\\", "/").replace(/^\/([a-z]:\/)/i, "$1");
  return /^(?:[a-z]:\/|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function ToolExecutionFilePaths({ paths, children }: {
  paths: readonly string[];
  children: ReactNode;
}) {
  const directories = useMemo(() => {
    const targets = new Map(paths.map((path) => [toolFilePathKey(path), path]));
    const labels = filePathLabels([...targets.values()]);
    return new Map([...targets].flatMap(([key, path]) => {
      const directory = labels.get(path)?.directory;
      return directory ? [[key, directory] as const] : [];
    }));
  }, [paths]);
  return <ToolFileDirectories.Provider value={directories}>{children}</ToolFileDirectories.Provider>;
}

/** Shares the execution label and can observe the terminal text displayed by a tool card. */
export function ToolExecutionSource({
  label,
  onTerminalOutput,
  children,
}: {
  label: string | undefined;
  onTerminalOutput?: ((output: string | undefined) => void) | undefined;
  children: ReactNode;
}) {
  const content = label ? (
    <ToolSource.Provider value={label}>
      <div className="yomni-tool-source-scope">
        <small className="yomni-tool-source yomni-tool-source-fallback">{label}</small>
        {children}
      </div>
    </ToolSource.Provider>
  ) : children;
  return onTerminalOutput ? (
    <ToolTerminalOutput.Provider value={onTerminalOutput}>
      {content}
    </ToolTerminalOutput.Provider>
  ) : <>{content}</>;
}

/** Gives tool previews and composed flows one shared rail and content inset. */
export function ToolExecutionChain({
  children,
  locale = "zh",
  count = 1,
}: {
  children: ReactNode;
  locale?: "zh" | "en";
  count?: number;
}) {
  return (
    <section
      className="yomni-tool-execution-chain"
      aria-label={locale === "en" ? "Tool execution chain" : "工具执行链"}
    >
      <div className="yomni-tool-execution-chain-label">
        {count} {locale === "en" ? "tools" : "个工具"}
      </div>
      <div className="yomni-tool-execution-chain-content">{children}</div>
    </section>
  );
}
/** Preserve plain-text errors and output instead of making a renderer fail to load. */
export function parseToolOutput(result?: string): unknown {
  if (result === undefined) return undefined;
  try {
    return JSON.parse(result);
  } catch {
    return result;
  }
}
/** Show invocation context immediately, before asynchronous renderer data arrives. */
export function toolInputTarget(input: unknown): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  for (const key of [
    "query",
    "path",
    "filePath",
    "command",
    "url",
    "question",
    "action",
  ]) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim())
      return key === "path" || key === "filePath"
        ? value.trim()
        : value.trim().slice(0, 180);
  }
  return "";
}
export interface ToolExecutionProps {
  name: string;
  kind?:
    | "web"
    | "browser"
    | "file"
    | "edit"
    | "search"
    | "terminal"
    | "tasks"
    | "question"
    | undefined;
  title: string;
  target?: string;
  metric?: string;
  /** Optional measurements reported by a finished command. */
  commandOutcome?: { readonly exitCode?: number; readonly durationMs?: number } | undefined;
  tone?: "slate" | "blue" | "teal" | "violet" | "amber" | "rose";
  icon?: ReactNode;
  state: ToolExecutionState;
  input?: unknown;
  output?: unknown;
  error?: string | undefined;
  failureDetails?: ReactNode;
  /** Keep the supplied result mounted when a running tool reports failure. */
  preserveDetailsOnFailure?: boolean;
  children?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  locale?: "zh" | "en";
  className?: string;
  variant?: ExecutionStyle;
  awaitingInput?: boolean;
  awaitingApproval?: boolean;
}

export function ToolExecution({
  name,
  kind,
  title,
  target,
  metric,
  commandOutcome,
  tone = "slate",
  icon,
  state,
  input,
  output,
  error,
  failureDetails,
  preserveDetailsOnFailure = false,
  children,
  open,
  defaultOpen,
  onOpenChange,
  locale = "zh",
  className,
  variant,
  awaitingInput = false,
  awaitingApproval = false,
}: ToolExecutionProps) {
  const source = useContext(ToolSource);
  const reportTerminalOutput = useContext(ToolTerminalOutput);
  const fileDirectories = useContext(ToolFileDirectories);
  const approvalPending = awaitingApproval && state === "running";
  state = approvalPending ? "pending" : resolveToolExecutionState(name, state, output);
  const terminalArgs =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const terminalResult =
    (name === "skill_execute" && parseSkillResult(output)) ||
    (output && typeof output === "object"
      ? (output as Record<string, unknown>)
      : {});
  const terminalOutput =
    kind === "terminal" && state === "running" && typeof terminalResult.output === "string"
      ? terminalResult.output
      : undefined;
  useEffect(() => {
    reportTerminalOutput?.(terminalOutput || undefined);
  }, [reportTerminalOutput, terminalOutput]);
  useEffect(() => () => reportTerminalOutput?.(undefined), [reportTerminalOutput]);
  const terminalId = String(terminalArgs.tabId ?? terminalResult.tabId ?? "");
  const shortTerminalId =
    terminalId.length > 20
      ? `${terminalId.slice(0, 12)}…${terminalId.slice(-6)}`
      : terminalId;
  const controlTarget =
    name === "terminal_send"
      ? Array.isArray(terminalArgs.keys) && terminalArgs.keys.length
        ? terminalArgs.keys.join(" + ")
        : String(terminalArgs.input ?? "").replace(/\r?\n/g, "↵")
      : name === "terminal_open"
        ? String(terminalArgs.cwd ?? terminalResult.cwd ?? "")
        : name === "terminal_resize"
          ? `${terminalArgs.cols ?? terminalResult.cols ?? 80} × ${terminalArgs.rows ?? terminalResult.rows ?? 24}`
          : [
                "terminal_read",
                "terminal_wait",
                "terminal_focus",
                "terminal_close",
              ].includes(name ?? "")
            ? shortTerminalId
              ? `${locale === "en" ? "Terminal" : "终端"} ${shortTerminalId}`
              : ""
            : name === "terminal_list"
              ? ""
              : undefined;
  const browserTarget =
    kind === "browser"
      ? (terminalArgs.selector ??
        terminalArgs.ref ??
        terminalArgs.targetText ??
        terminalArgs.key ??
        terminalArgs.expression ??
        terminalArgs.url)
      : undefined;
  const extensionTarget = [
    "skill_execute",
    "extensions_manage",
    "skill_resource_read",
  ].includes(name ?? "")
    ? String(
        terminalResult.name ??
          terminalArgs.skill ??
          terminalArgs.skillId ??
          terminalArgs.path ??
          terminalArgs.source ??
          (
            {
              list:
                name === "skill_execute"
                  ? locale === "en"
                    ? "Available skills"
                    : "可用技能"
                  : locale === "en"
                    ? "Extensions"
                    : "扩展列表",
              read: locale === "en" ? "Skill instructions" : "技能指令",
              resolve: locale === "en" ? "Resolve source" : "解析来源",
              install: locale === "en" ? "Install extension" : "安装扩展",
              connect: locale === "en" ? "Connect MCP" : "连接 MCP",
              enable: locale === "en" ? "Update skill state" : "更新技能状态",
            } as Record<string, string>
          )[String(terminalArgs.action)] ??
          "",
      )
    : undefined;
  const displayTarget =
    target !== undefined
      ? target.trim()
      : (extensionTarget ??
        controlTarget ??
        (typeof browserTarget === "string"
          ? browserTarget
          : toolInputTarget(input)));
  const Glyph = kind
    ? {
        web: Globe2,
        browser: Globe2,
        file: FileText,
        edit: FilePenLine,
        search: Search,
        terminal: SquareTerminal,
        tasks: ListTodo,
        question: MessageCircleQuestion,
      }[kind]
    : Wrench;
  const style = useExecutionStyle(variant);
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const [rawOpen, setRawOpen] = useState(false);
  const parentVisible = useDisclosureVisibility();
  const [elapsed, setElapsed] = useState(0);
  const currentOpen =
    awaitingInput || (open ?? internalOpen ?? state === "running");
  const id = useId();
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(
    null,
  );
  const zh = locale !== "en";
  const file = kind === "file" || kind === "edit";
  const fileDirectory = file ? fileDirectories?.get(toolFilePathKey(displayTarget)) : undefined;
  const result =
    output && typeof output === "object" && !Array.isArray(output)
      ? (output as Record<string, unknown>)
      : undefined;
  const failedTerminal = state === "failed" && kind === "terminal" ? result : undefined;
  const keepDetails = preserveDetailsOnFailure && children != null;
  const readerOpenedDetails = useRef(false);
  function retainReading(event: { target: EventTarget; deltaY?: number; key?: string }) {
    if (readerOpenedDetails.current || !isLiveTerminalReading(event)) return;
    readerOpenedDetails.current = true;
    if (open === undefined) setInternalOpen(true);
    onOpenChange?.(true);
  }
  const failedCommand = typeof failedTerminal?.command === "string"
    ? failedTerminal.command
    : undefined;
  const failedOutput = typeof failedTerminal?.output === "string"
    ? failedTerminal.output
    : typeof failedTerminal?.stdout === "string" ? failedTerminal.stdout : undefined;
  const directory =
    result?.type === "directory" || Array.isArray(result?.entries);
  const fileName = file
    ? displayTarget
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .at(-1) || displayTarget
    : kind === "terminal" && /^[\da-f]{8}-[\da-f-]{27}$/i.test(displayTarget)
      ? `${displayTarget.slice(0, 12)}…${displayTarget.slice(-6)}`
      : displayTarget;
  const displayTitle =
    file && /^(读取文件或目录|Read file or directory)$/.test(title)
      ? directory
        ? zh
          ? "读取目录"
          : "Read directory"
        : zh
          ? "读取文件"
          : "Read file"
      : title;
  const contentLines =
    typeof result?.content === "string" && result.content
      ? result.content.split(/\r?\n/)
      : [];
  const firstLine = contentLines[0]?.match(/^\s*(\d+):/);
  const lineMetric =
    file && firstLine
      ? `L${firstLine[1]}–${Number(firstLine[1]) + contentLines.length - 1}`
      : undefined;
  const terminalMetric =
    name === "terminal_execute" && result
      ? result.status === "timed_out"
        ? zh
          ? "超时"
          : "Timed out"
        : result.status === "cancelled"
          ? result.stoppedBy === "user"
            ? zh
              ? "用户终止"
              : "Stopped by user"
            : zh
              ? "已取消"
              : "Cancelled"
          : result.status === "running" && result.pid
            ? `${zh ? "后台运行" : "Background"} · PID ${result.pid}`
            : typeof result.exitCode === "number"
              ? `${zh ? "退出码" : "Exit code"} ${result.exitCode}`
              : undefined
      : commandOutcome
        ? [
            typeof commandOutcome.exitCode === "number"
              ? `${zh ? "退出码" : "Exit code"} ${commandOutcome.exitCode}`
              : "",
            typeof commandOutcome.durationMs === "number"
              ? `${(commandOutcome.durationMs / 1000).toFixed(1)} s`
              : "",
          ].filter(Boolean).join(" · ")
        : undefined;
  const displayMetric =
    terminalMetric ??
    (directory
      ? `${Array.isArray(result?.entries) ? result.entries.length : 0} ${zh ? "项" : "items"}`
      : (lineMetric ?? metric));
  const editFiles =
    kind === "edit" && result
      ? Array.isArray(result.files)
        ? result.files
        : Array.isArray(result.changes)
          ? result.changes
          : [result]
      : [];
  const editStats = editFiles.reduce<
    { added: number; removed: number } | undefined
  >((stats, item) => {
    if (
      !item ||
      typeof item !== "object" ||
      !("before" in item) ||
      !("after" in item) ||
      typeof item.before !== "string" ||
      typeof item.after !== "string"
    )
      return stats;
    const diff = lineDiff(item.before, item.after);
    return {
      added: (stats?.added ?? 0) + diff.added,
      removed: (stats?.removed ?? 0) + diff.removed,
    };
  }, undefined);
  const status =
    approvalPending
      ? zh ? "等待审批" : "Awaiting approval"
      : state === "pending"
      ? zh
        ? "等待执行"
        : "Pending"
      : state === "running"
        ? zh
          ? "执行中"
          : "Running"
        : state === "done"
          ? zh
            ? "已完成"
            : "Completed"
          : state === "failed"
            ? zh
              ? "执行失败"
              : "Failed"
            : zh
              ? "已中断"
              : "Interrupted";
  useEffect(() => {
    if (state !== "running") return;
    const started = Date.now();
    setElapsed(0);
    const timer = window.setInterval(
      () => setElapsed((Date.now() - started) / 1000),
      250,
    );
    return () => window.clearInterval(timer);
  }, [state]);
  const toggle = () => {
    if (awaitingInput) return;
    if (open === undefined) setInternalOpen(!currentOpen);
    onOpenChange?.(!currentOpen);
  };
  return (
    <ToolHeaderActions.Provider value={actionsTarget}>
      <section
        className={cx("yomni-tool-execution", className)}
        data-kind={kind}
        data-state={state}
        data-tone={tone}
        data-variant={style}
        data-awaiting-input={awaitingInput || undefined}
        data-open={currentOpen}
      >
        <span
          className="yomni-tool-execution-indicator"
          role="img"
          aria-label={status}
        >
          <span className="yomni-tool-execution-dot" />
        </span>
        <div className="yomni-tool-execution-header-row">
          <Tooltip content={file ? displayTarget : undefined}>
            <button
              type="button"
              className="yomni-tool-execution-summary"
              aria-expanded={currentOpen}
              aria-controls={id}
              onClick={toggle}
            >
              <span className="yomni-tool-execution-badge">
                {icon ?? <Glyph size={13} />}
                {kind === "terminal" && name === "terminal_execute" && displayTarget && state === "done"
                  ? (zh ? "已运行" : "Ran") : displayTitle}
              </span>
              {state === "running" && (
                <LoaderCircle
                  size={13}
                  className="yomni-tool-execution-spin yomni-tool-execution-running"
                  aria-hidden="true"
                />
              )}
              {displayTarget && (
                <>
                  <span className="yomni-tool-execution-divider">/</span>
                  <strong
                    className="yomni-tool-execution-target"
                  >
                    {file && (
                      <FileTypeIcon
                        path={displayTarget}
                        kind={directory ? "directory" : "file"}
                      />
                    )}
                    <span>{fileName}</span>
                    {fileDirectory && (
                      <span className="yomni-tool-execution-directory">{fileDirectory}</span>
                    )}
                  </strong>
                </>
              )}
              {(approvalPending || state === "running" ||
                state === "interrupted" ||
                terminalMetric ||
                (state === "done" && (editStats || displayMetric))) && (
                <span
                  className={`yomni-tool-execution-metric${editStats ? " yomni-tool-execution-diff-metric" : ""}`}
                  data-state={state}
                  data-terminal-status={
                    name === "terminal_execute"
                      ? result?.status === "timed_out"
                        ? "timed_out"
                        : state === "failed"
                          ? "failed"
                          : (result?.status as string)
                      : undefined
                  }
                >
                  {state === "running" ? (
                    <>
                      <span className="yomni-tool-execution-pulse">
                        <i />
                        <i />
                        <i />
                      </span>
                      {elapsed.toFixed(1)} s
                    </>
                  ) : state === "done" ? (
                    editStats ? (
                      <>
                        <span className="added">+{editStats.added}</span>
                        {editStats.removed > 0 && (
                          <span className="removed">−{editStats.removed}</span>
                        )}
                      </>
                    ) : (
                      displayMetric
                    )
                  ) : (
                    (terminalMetric ?? status)
                  )}
                </span>
              )}
              <ChevronRight
                size={13}
                className={
                  currentOpen
                    ? "yomni-tool-execution-chevron open"
                    : "yomni-tool-execution-chevron"
                }
              />
            </button>
          </Tooltip>
          <div
            className="yomni-tool-execution-header-actions"
            ref={setActionsTarget}
          />
        </div>
        <AgentDisclosure open={currentOpen} id={id}>
          <div className="yomni-tool-execution-detail">
            <div className="yomni-tool-execution-body">
              {!approvalPending && state === "failed" && (
                <>
                  <div className="yomni-tool-execution-error" role="alert">
                    <AlertCircle size={17} />
                    {error?.trim() ||
                      (typeof output === "object" && output && "error" in output
                        ? String(output.error)
                        : typeof output === "string"
                          ? output
                          : name === "terminal_execute" &&
                              result?.status === "timed_out"
                            ? zh
                              ? "命令执行超时"
                              : "Command timed out"
                            : status)}
                  </div>
                  {failureDetails}
                  {!keepDetails && (failedCommand || failedOutput) && (
                    <div className="yomni-terminal-failure-console">
                      <AgentConsoleResult
                        command={failedCommand}
                        output={failedOutput}
                        cwd={typeof failedTerminal?.cwd === "string" ? failedTerminal.cwd : undefined}
                      />
                    </div>
                  )}
                </>
              )}
              {approvalPending ? null : state === "pending" ? (
                <div className="yomni-tool-execution-empty" role="status">
                  {status}
                </div>
              ) : keepDetails ? (
                <div
                  className={state === "failed" && kind === "terminal" ? "yomni-terminal-failure-console" : undefined}
                  data-live-terminal-reading={state === "running" && kind === "terminal" ? "" : undefined}
                  onWheelCapture={retainReading}
                  onKeyDownCapture={retainReading}
                >
                  {children}
                </div>
              ) : state === "failed" ? null : children ?? (state === "running" ? (
                <div className="yomni-tool-execution-live" role="status">
                  <LoaderCircle
                    className="yomni-tool-execution-spin"
                    size={20}
                  />
                  <span>
                    {zh
                      ? "工具仍在工作，结果返回后会自动更新"
                      : "Results will appear when the tool finishes"}
                  </span>
                  <small>{elapsed.toFixed(1)} s</small>
                </div>
              ) : (
                <ToolExecutionData value={output} />
              ))}
            </div>
            <details
              className="yomni-tool-execution-raw"
              onToggle={(event) => setRawOpen(event.currentTarget.open)}
            >
              <summary>
                <Braces size={13} />
                {zh ? "调用详情" : "Call details"}
                {source && <small className="yomni-tool-source yomni-tool-source-header">{source}</small>}
              </summary>
              {currentOpen && parentVisible && rawOpen && (
                <>
                  <span>{zh ? "参数" : "Arguments"}</span>
                  <pre>{JSON.stringify(input, null, 2)}</pre>
                  {output !== undefined && (
                    <>
                      <span>{zh ? "原始结果" : "Raw output"}</span>
                      <pre>
                        {typeof output === "string"
                          ? output
                          : JSON.stringify(output, null, 2)}
                      </pre>
                    </>
                  )}
                </>
              )}
            </details>
          </div>
        </AgentDisclosure>
      </section>
    </ToolHeaderActions.Provider>
  );
}

export function ToolExecutionData({
  value,
  depth = 0,
}: {
  value: unknown;
  depth?: number;
}) {
  if (value === null || value === undefined)
    return <span className="yomni-tool-execution-empty">无内容</span>;
  if (typeof value === "boolean")
    return (
      <span
        className={value ? "yomni-tool-execution-yes" : "yomni-tool-execution-empty"}
      >
        {value ? "是" : "否"}
      </span>
    );
  if (typeof value === "number")
    return (
      <strong className="yomni-tool-execution-number">
        {value.toLocaleString()}
      </strong>
    );
  if (typeof value === "string")
    return value.includes("\n") || value.length > 160 ? (
      <pre className="yomni-tool-execution-text">{value}</pre>
    ) : (
      <span>{value || "—"}</span>
    );
  if (depth > 4)
    return <span className="yomni-tool-execution-empty">请查看原始结果</span>;
  if (Array.isArray(value))
    return (
      <div className="yomni-tool-execution-list">
        {value.slice(0, 20).map((item, index) => (
          <div key={index}>
            <ToolExecutionData value={item} depth={depth + 1} />
          </div>
        ))}
      </div>
    );
  return (
    <dl className="yomni-tool-execution-fields">
      {Object.entries(value)
        .slice(0, 35)
        .map(([key, item]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>
              <ToolExecutionData value={item} depth={depth + 1} />
            </dd>
          </div>
        ))}
    </dl>
  );
}
