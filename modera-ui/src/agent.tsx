"use client";
import {
  useId,
  useState,
  type ReactNode,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowUpRight,
  Check,
  Circle,
  CircleAlert,
  Copy,
  LoaderCircle,
  Square,
  ArrowUp,
} from "lucide-react";
import { Badge, Button, Disclosure, IconButton } from "./primitives.js";
import { useLabel } from "./provider.js";
export type ToolState =
  "pending" | "running" | "success" | "error" | "cancelled";
export interface ToolResultProps {
  title: string;
  state: ToolState;
  summary: string;
  children?: ReactNode;
  actions?: ReactNode;
  defaultOpen?: boolean;
}
export function ToolResult({
  title,
  state,
  summary,
  children,
  actions,
  defaultOpen = false,
}: ToolResultProps) {
  const t = useLabel();
  const labels = {
    pending: t("等待中", "Pending"),
    running: t("执行中", "Running"),
    success: t("已完成", "Completed"),
    error: t("失败", "Failed"),
    cancelled: t("已取消", "Cancelled"),
  };
  const Icon =
    state === "running"
      ? LoaderCircle
      : state === "success"
        ? Check
        : state === "error"
          ? CircleAlert
          : Circle;
  return (
    <section className={`mu-tool mu-tool-${state}`} aria-label={title}>
      <div className="mu-tool-head">
        <Icon
          size={16}
          aria-hidden
          className={state === "running" ? "mu-spin" : ""}
        />
        <strong>{title}</strong>
        <Badge tone={state === "error" ? "danger" : "neutral"}>
          {labels[state]}
        </Badge>
      </div>
      <p className={state === "error" ? "mu-error" : "mu-hint"}>{summary}</p>
      {children && (
        <Disclosure
          title={t("查看详情", "View details")}
          defaultOpen={defaultOpen}
        >
          {children}
        </Disclosure>
      )}
      {actions && <div className="mu-actions">{actions}</div>}
    </section>
  );
}
export interface Source {
  id: string;
  title: string;
  url: string;
  description?: string;
}
function publicUrl(value: string) {
  try {
    const u = new URL(value);
    return ["https:", "http:"].includes(u.protocol) &&
      !u.username &&
      !u.password
      ? u
      : null;
  } catch {
    return null;
  }
}
export function SourceList({
  items,
  emptyLabel,
}: {
  items: readonly Source[];
  emptyLabel?: string;
}) {
  const t = useLabel();
  if (!items.length)
    return (
      <p className="mu-hint">{emptyLabel || t("没有找到结果", "No results")}</p>
    );
  return (
    <ol className="mu-sources">
      {items.map((item, i) => {
        const url = publicUrl(item.url);
        return (
          <li key={item.id}>
            <span className="mu-source-index">
              {String(i + 1).padStart(2, "0")}
            </span>
            <div>
              {url ? (
                <a
                  href={url.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mu-source-link"
                >
                  {item.title}
                  <ArrowUpRight size={14} />
                </a>
              ) : (
                <strong>{item.title}</strong>
              )}
              {url && <div className="mu-hint">{url.host}</div>}
              {item.description && <p>{item.description}</p>}
              {!url && (
                <span className="mu-error">
                  {t("链接不可用", "Link unavailable")}
                </span>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
export function CodeBlock({
  code,
  label = "Code",
}: {
  code: string;
  label?: string;
}) {
  const t = useLabel();
  const [feedback, setFeedback] = useState("");
  return (
    <div className="mu-code">
      <div className="mu-code-header">
        <span>{label}</span>
        <Button
          size="sm"
          variant="ghost"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              setFeedback(t("已复制", "Copied"));
            } catch {
              setFeedback(
                t(
                  "复制失败，请手动选择文本",
                  "Copy failed. Select text manually",
                ),
              );
            }
          }}
        >
          <Copy size={13} />
          {t("复制", "Copy")}
        </Button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
      <span className="mu-copy-feedback" role="status">
        {feedback}
      </span>
    </div>
  );
}
export function LogView({
  text,
  maxLines = 200,
  label,
}: {
  text: string;
  maxLines?: number;
  label?: string;
}) {
  const t = useLabel();
  const lines = text.split("\n"),
    limit = Math.max(1, Math.floor(maxLines) || 200),
    hidden = Math.max(0, lines.length - limit);
  return (
    <div>
      {hidden > 0 && (
        <p className="mu-hint">
          {t(
            `仅显示最近 ${limit} 行，另有 ${hidden} 行未展示。`,
            `Showing last ${limit} lines; ${hidden} earlier lines omitted.`,
          )}
        </p>
      )}
      <CodeBlock
        label={label || t("执行输出", "Execution output")}
        code={lines.slice(-limit).join("\n")}
      />
    </div>
  );
}
export interface DiffLine {
  kind: "context" | "add" | "remove";
  text: string;
  line?: number;
}
export function DiffView({
  lines,
  label,
}: {
  lines: readonly DiffLine[];
  label: string;
}) {
  return (
    <figure className="mu-diff">
      <figcaption>{label}</figcaption>
      <pre>
        {lines.map((line, i) => (
          <div key={i} className={`mu-diff-${line.kind}`}>
            <span className="mu-diff-line">{line.line ?? ""}</span>
            <span>
              {line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}
            </span>
            <code>{line.text}</code>
          </div>
        ))}
      </pre>
    </figure>
  );
}
export interface TaskItem {
  id: string;
  label: string;
  state: "pending" | "running" | "done";
}
export function TaskList({
  items,
  label,
}: {
  items: readonly TaskItem[];
  label: string;
}) {
  const t = useLabel();
  return (
    <ul className="mu-tasks" aria-label={label}>
      {items.map((item) => (
        <li key={item.id}>
          {item.state === "done" ? (
            <Check size={15} />
          ) : item.state === "running" ? (
            <LoaderCircle size={15} className="mu-spin" />
          ) : (
            <Circle size={15} />
          )}
          <span>{item.label}</span>
          <span className="mu-sr-only">
            {item.state === "done"
              ? t("已完成", "Completed")
              : item.state === "running"
                ? t("执行中", "Running")
                : t("等待中", "Pending")}
          </span>
        </li>
      ))}
    </ul>
  );
}
export interface ApprovalCardProps {
  title: string;
  description: string;
  state: "pending" | "approved" | "rejected";
  onDecision: (decision: "approve" | "reject") => void | Promise<void>;
  approveLabel?: string;
  rejectLabel?: string;
}
/** The host supplies the authoritative state; callbacks never grant capabilities here. */
export function ApprovalCard({
  title,
  description,
  state,
  onDecision,
  approveLabel,
  rejectLabel,
}: ApprovalCardProps) {
  const t = useLabel(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const id = useId();
  async function decide(d: "approve" | "reject") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onDecision(d);
    } catch {
      setError(t("操作未完成，请重试", "Action failed. Try again"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mu-approval" aria-labelledby={id}>
      <div className="mu-eyebrow">{t("需要你的确认", "Your decision")}</div>
      <h3 id={id}>{title}</h3>
      <p className="mu-hint">{description}</p>
      {state === "pending" ? (
        <div className="mu-actions">
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void decide("approve")}
          >
            {approveLabel || t("允许一次", "Allow once")}
          </Button>
          <Button disabled={busy} onClick={() => void decide("reject")}>
            {rejectLabel || t("拒绝", "Deny")}
          </Button>
        </div>
      ) : (
        <Badge>
          {state === "approved"
            ? t("已允许", "Allowed")
            : t("已拒绝", "Denied")}
        </Badge>
      )}
      {error && (
        <p role="alert" className="mu-error">
          {error}
        </p>
      )}
    </section>
  );
}
export function Message({
  role,
  label,
  children,
}: {
  role: "user" | "assistant";
  label: string;
  children: ReactNode;
}) {
  return (
    <article className={`mu-message mu-message-${role}`} aria-label={label}>
      <div className="mu-message-label">{label}</div>
      <div>{children}</div>
    </article>
  );
}
export interface ComposerProps {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: (value: string) => void;
  onStop?: () => void;
  running?: boolean;
  disabled?: boolean;
  label: string;
  placeholder?: string;
}
export function Composer({
  value,
  onValueChange,
  onSubmit,
  onStop,
  running = false,
  disabled = false,
  label,
  placeholder,
}: ComposerProps) {
  const t = useLabel();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim() && !running && !disabled) onSubmit(value.trim());
  };
  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing &&
      e.keyCode !== 229
    ) {
      e.preventDefault();
      if (value.trim() && !running && !disabled) onSubmit(value.trim());
    }
  }
  return (
    <form className="mu-composer" onSubmit={submit}>
      <textarea
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        onKeyDown={key}
        aria-label={label}
        placeholder={placeholder}
        disabled={disabled}
        rows={3}
      />
      <div className="mu-composer-footer">
        <span>{t("Shift + Enter 换行", "Shift + Enter for a new line")}</span>
        {running ? (
          <IconButton
            aria-label={t("停止", "Stop")}
            onClick={onStop}
            disabled={!onStop || disabled}
          >
            <Square size={15} />
          </IconButton>
        ) : (
          <IconButton
            type="submit"
            variant="primary"
            aria-label={t("发送", "Send")}
            disabled={!value.trim() || disabled}
          >
            <ArrowUp size={17} />
          </IconButton>
        )}
      </div>
    </form>
  );
}
