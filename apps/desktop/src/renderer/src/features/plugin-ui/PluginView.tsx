import { FileTypeIcon } from "@anypal/ui/files";
import {
  Button,
  Select,
  Input,
  Textarea,
  ToggleRow,
} from "@anypal/ui/primitives";
import { Tooltip } from "@anypal/ui/tooltip";
import { MenuAction } from "@anypal/ui/menu";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  CheckCircle2,
  Circle,
  CircleDot,
  Copy,
  ExternalLink,
  FileText,
  Globe2,
  LoaderCircle,
  Search,
  Trash2,
  Send,
  GitBranch,
  GitFork,
  ChevronLeft,
  ChevronRight,
  Settings,
} from "@anypal/ui/icons";
import type { PluginUiNode } from "@anypal/contracts";
import { usePluginUi } from "./PluginUiProvider";
import { PluginDiff } from "./PluginDiff";
import { PluginChoiceForm } from "./PluginChoiceForm";
import "./console.css";
import { usePanels } from "../panels/PanelProvider";
import { pluginApi } from "../../app/plugin-api";

interface Props {
  nodes: readonly PluginUiNode[];
  busy: boolean;
  act(action: string, value?: string): Promise<boolean>;
}
export function PluginView({ nodes, busy, act }: Props): React.JSX.Element {
  const { open, descriptors, openConversation } = usePluginUi();
  const panels = usePanels();
  return (
    <div className="plugin-view">
      {nodes.map((node, index) => {
        switch (node.type) {
          case "choice-list":
            return (
              <PluginChoiceList key={index} node={node} busy={busy} act={act} />
            );
          case "configuration-link":
            return (
              <MenuAction
                key={index}
                icon={
                  node.icon === "branch" ? (
                    <GitBranch size={14} />
                  ) : (
                    <Settings size={14} />
                  )
                }
                shortcut={node.value ?? ""}
                trailing={<ChevronRight size={14} aria-hidden />}
                disabled={busy}
                onSelect={() => {
                  void act(node.action);
                }}
              >
                {node.label}
              </MenuAction>
            );
          case "toggle":
            return (
              <ToggleRow
                key={index}
                label={node.label}
                icon={
                  node.icon === "worktree" ? <GitFork size={15} /> : undefined
                }
                checked={node.checked}
                description={node.description}
                disabled={busy || !!node.disabled}
                onCheckedChange={(checked) => {
                  void act(node.action, String(checked));
                }}
              />
            );
          case "conversation-link":
            return (
              <ConversationLink
                key={index}
                label={node.label}
                sessionId={node.sessionId}
                messageId={node.messageId}
                open={openConversation}
                onNavigated={() => open("")}
              />
            );
          case "skill-import":
            return (
              <SkillImport key={index} label={node.label} path={node.path} />
            );
          case "status":
            return (
              <div key={index} className={`plugin-status-row ${node.state}`}>
                {node.state === "done" ? (
                  <CheckCircle2 size={16} />
                ) : node.state === "running" ? (
                  <CircleDot size={16} />
                ) : (
                  <Circle size={16} />
                )}
                <span>{node.label}</span>
                {node.detail && <small>{node.detail}</small>}
              </div>
            );
          case "link":
            return (
              <article
                key={index}
                className={`plugin-link${node.icon ? " has-icon" : ""}`}
              >
                <div className="plugin-link-head">
                  {node.icon ? (
                    <img className="plugin-link-icon" src={node.icon} alt="" />
                  ) : (
                    <FileText size={13} />
                  )}
                  <a
                    href={node.url}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(event) => {
                      if (
                        !event.ctrlKey &&
                        !event.metaKey &&
                        panels.openWeb(node.url, node.label)
                      )
                        event.preventDefault();
                    }}
                  >
                    {node.label}
                  </a>
                  <a
                    className="plugin-link-external"
                    href={node.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={11} />
                  </a>
                </div>
                <div className="plugin-link-url">
                  <Globe2 size={10} />
                  <span>{new URL(node.url).hostname}</span>
                </div>
              </article>
            );
          case "result-list":
            return <PluginResultList key={index} node={node} />;
          case "choice-form":
            return (
              <PluginChoiceForm key={index} node={node} busy={busy} act={act} />
            );
          case "console":
            return (
              <section key={index} className="plugin-console">
                <div className="plugin-console-cwd">{node.cwd}</div>
                {node.description && (
                  <div className="plugin-console-description">
                    {node.description}
                  </div>
                )}
                {node.command && (
                  <pre className="plugin-console-command">
                    <span>$ </span>
                    {node.command}
                  </pre>
                )}
                {node.output && (
                  <pre className="plugin-console-output">{node.output}</pre>
                )}
                {node.status && (
                  <div className="plugin-console-status" role="status">
                    {node.status}
                  </div>
                )}
              </section>
            );
          case "code":
            return (
              <pre key={index} className="plugin-code">
                <code>{node.text}</code>
              </pre>
            );
          case "table":
            return (
              <div
                key={index}
                style={{
                  overflow: "auto",
                  maxHeight: 420,
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                }}
                tabIndex={0}
              >
                <table
                  style={{
                    borderCollapse: "collapse",
                    width: "100%",
                    fontSize: 12,
                  }}
                >
                  {node.caption && (
                    <caption style={{ textAlign: "left", padding: 8 }}>
                      {node.caption}
                    </caption>
                  )}
                  <thead>
                    <tr>
                      {node.columns.map((column, i) => (
                        <th
                          key={i}
                          scope="col"
                          style={{
                            padding: 8,
                            textAlign: "left",
                            borderBottom: "1px solid var(--border)",
                          }}
                        >
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {node.rows.map((row, i) => (
                      <tr key={i}>
                        {row.map((cell, j) => (
                          <td
                            key={j}
                            style={{
                              padding: 8,
                              verticalAlign: "top",
                              whiteSpace: "pre-wrap",
                              overflowWrap: "anywhere",
                              maxWidth: 360,
                              borderBottom: "1px solid var(--border)",
                            }}
                          >
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "document":
            return <PluginDocument key={index} node={node} />;
          case "progress":
            return (
              <div key={index} className="plugin-progress" role="status">
                <span className="plugin-progress-icon">
                  <LoaderCircle size={15} />
                </span>
                <span className="plugin-progress-copy">
                  <strong>{node.label}</strong>
                  {node.description && <small>{node.description}</small>}
                </span>
              </div>
            );
          case "diff":
            return <PluginDiff key={index} node={node} />;
          case "text":
            return (
              <span key={index} className={`plugin-text ${node.tone ?? ""}`}>
                {node.text}
              </span>
            );
          case "stack":
          case "row":
            return (
              <div key={index} className={`plugin-${node.type}`}>
                <PluginView nodes={node.children} busy={busy} act={act} />
              </div>
            );
          case "open-slot":
            return (
              <button
                key={index}
                className="plugin-open-slot"
                onClick={() =>
                  descriptors.find((item) => item.id === node.target)?.slot ===
                  "pal.ui.panel"
                    ? panels.open(node.target, node.label)
                    : open(node.target)
                }
                disabled={
                  !descriptors.some(
                    (item) =>
                      item.id === node.target &&
                      (item.slot === "pal.conversation.header" ||
                        item.slot === "pal.ui.panel"),
                  )
                }
              >
                {node.label} ↗
              </button>
            );
          case "form":
            return (
              <PluginForm
                key={`${index}:${node.context ?? ""}`}
                node={node}
                busy={busy}
                act={act}
              />
            );
          case "select":
            return (
              <Select
                key={`${index}:${node.context ?? ""}`}
                label={node.label}
                value={node.value}
                disabled={busy}
                options={node.options.map((option) => ({ ...option }))}
                onValueChange={(value) => {
                  void act(
                    node.action,
                    node.context === undefined
                      ? value
                      : JSON.stringify({ context: node.context, value }),
                  );
                }}
              />
            );
          case "button": {
            const Icon = node.icon
              ? {
                  circle: Circle,
                  progress: CircleDot,
                  check: CheckCircle2,
                  trash: Trash2,
                }[node.icon]
              : undefined;
            return (
              <Tooltip key={index} content={node.label}>
                <Button
                  type="button"
                  className={
                    node.quiet ? "plugin-icon-action" : "plugin-action"
                  }
                  aria-label={node.label}
                  disabled={busy}
                  onClick={() => void act(node.action, node.value)}
                >
                  {Icon ? <Icon size={15} /> : node.label}
                </Button>
              </Tooltip>
            );
          }
        }
      })}
    </div>
  );
}
function PluginChoiceList({
  node,
  busy,
  act,
}: {
  node: Extract<PluginUiNode, { type: "choice-list" }>;
  busy: boolean;
  act: Props["act"];
}) {
  const [query, setQuery] = useState("");
  const groups = node.groups
    .map((group) => ({
      ...group,
      options: group.options.filter((option) =>
        option.label
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase()),
      ),
    }))
    .filter((group) => group.options.length);
  return (
    <div className="plugin-choice-list">
      <button
        className="plugin-choice-back"
        type="button"
        disabled={busy}
        onClick={() => void act(node.backAction)}
      >
        <ChevronLeft size={15} aria-hidden />
        {node.title}
      </button>
      <label className="plugin-choice-search">
        <Search size={15} aria-hidden />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={node.searchPlaceholder}
          aria-label={node.searchPlaceholder}
        />
      </label>
      <div className="plugin-choice-groups">
        {groups.map((group, groupIndex) => (
          <div className="plugin-choice-group" key={groupIndex}>
            {group.label && (
              <div className="plugin-choice-group-label">{group.label}</div>
            )}
            {group.options.map((option) => (
              <button
                key={option.value}
                type="button"
                className="plugin-choice-option"
                aria-current={
                  option.value === node.selectedValue ? "true" : undefined
                }
                disabled={busy}
                onClick={() => void act(node.action, option.value)}
              >
                {option.icon === "branch" && (
                  <GitBranch size={15} aria-hidden />
                )}
                <span>{option.label}</span>
                {option.value === node.selectedValue && (
                  <Check size={15} aria-hidden />
                )}
              </button>
            ))}
          </div>
        ))}
        {groups.length === 0 && (
          <div className="plugin-choice-empty">{node.searchPlaceholder}</div>
        )}
      </div>
    </div>
  );
}
function PluginResultList({
  node,
}: {
  node: Extract<PluginUiNode, { type: "result-list" }>;
}): React.JSX.Element {
  const panels = usePanels();
  return (
    <section className="plugin-result-list">
      <div className="plugin-result-meta">
        {node.query && (
          <span>
            <Search size={12} />
            {node.queryLabel && <em>{node.queryLabel}</em>}
            <code>{node.query}</code>
          </span>
        )}
        <span className="plugin-result-counts">
          {node.limitLabel && <small>{node.limitLabel}</small>}
          <small>
            {node.items.length} {node.countLabel ?? "results"}
          </small>
        </span>
      </div>
      <div className="plugin-result-items">
        {node.items.map((item, index) => {
          const host = new URL(item.url).hostname.replace(/^www\./, "");
          return (
            <article
              className="plugin-result-item"
              key={`${item.url}:${index}`}
            >
              <span className="plugin-result-rank">
                <span>{index + 1}</span>
                {item.icon && (
                  <img
                    src={item.icon}
                    alt=""
                    onError={(event) => {
                      event.currentTarget.style.display = "none";
                    }}
                  />
                )}
              </span>
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => {
                  if (
                    !event.ctrlKey &&
                    !event.metaKey &&
                    panels.openWeb(item.url, item.title)
                  )
                    event.preventDefault();
                }}
              >
                {item.title}
              </a>
              <a
                className="plugin-result-open"
                href={item.url}
                target="_blank"
                rel="noreferrer"
              >
                <ExternalLink size={12} />
              </a>
              <small>
                <Globe2 size={11} />
                {host}
              </small>
              {item.description && <p>{item.description}</p>}
            </article>
          );
        })}
      </div>
    </section>
  );
}
function PluginDocument({
  node,
}: {
  node: Extract<PluginUiNode, { type: "document" }>;
}): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const { i18n } = useTranslation();
  const chinese = i18n.language.toLowerCase().startsWith("zh");
  const expandable = node.text.length > 360 || node.text.split("\n").length > 6;
  return (
    <section
      className={`plugin-document${expandable ? " expandable" : ""}${expanded ? " expanded" : ""}`}
    >
      <header>
        <span>
          <FileTypeIcon path={node.label ?? ""} />
          {node.label}
        </span>
        <span className="plugin-document-actions">
          {node.meta && <small>{node.meta}</small>}
          <Tooltip content={chinese ? "复制" : "Copy"}>
            <button
              type="button"
              aria-label={chinese ? "复制" : "Copy"}
              onClick={() =>
                void navigator.clipboard.writeText(node.text).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1400);
                })
              }
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          </Tooltip>
        </span>
      </header>
      <div className="plugin-document-body">
        {expanded ? node.text : (node.previewText ?? node.text)}
      </div>
      {expandable && (
        <footer>
          <button type="button" onClick={() => setExpanded((value) => !value)}>
            {expanded
              ? (node.collapseLabel ?? (chinese ? "收起" : "Collapse"))
              : (node.expandLabel ?? (chinese ? "展开" : "Expand"))}
          </button>
        </footer>
      )}
    </section>
  );
}
function ConversationLink({
  label,
  sessionId,
  messageId,
  open,
  onNavigated,
}: {
  label: string;
  sessionId: string;
  messageId: string | undefined;
  open(id: string, messageId?: string): Promise<boolean>;
  onNavigated(): void;
}): React.JSX.Element {
  const [unavailable, setUnavailable] = useState(false);
  return (
    <span>
      <button
        className="plugin-action"
        onClick={() => {
          void open(sessionId, messageId)
            .then((ok) => {
              setUnavailable(!ok);
              if (ok) onNavigated();
            })
            .catch(() => setUnavailable(true));
        }}
      >
        {label}
      </button>
      {unavailable && <small role="status">来源不存在或不属于当前项目</small>}
    </span>
  );
}
function SkillImport({
  label,
  path,
}: {
  label: string;
  path: string;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div>
      <button
        className="plugin-action"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError("");
          void pluginApi
            .importSkill(path)
            .catch((cause) => setError(String(cause)))
            .finally(() => setBusy(false));
        }}
      >
        {label}
      </button>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

function PluginForm({
  node,
  busy,
  act,
}: {
  node: Extract<PluginUiNode, { type: "form" }>;
  busy: boolean;
  act: Props["act"];
}): React.JSX.Element {
  const [value, setValue] = useState(node.initialValue ?? "");
  return (
    <form
      className={`plugin-form${node.multiline ? " plugin-form-multiline" : ""}`}
      onSubmit={(event) => {
        event.preventDefault();
        const submitted = value;
        void act(
          node.action,
          node.context === undefined
            ? submitted
            : JSON.stringify({ context: node.context, text: submitted }),
        ).then((ok) => {
          if (ok && node.initialValue === undefined)
            setValue((current) => (current === submitted ? "" : current));
        });
      }}
    >
      {node.multiline ? (
        <Textarea
          label={node.placeholder ?? node.label}
          hideLabel
          aria-label={node.placeholder}
          placeholder={node.placeholder}
          maxLength={node.maxLength}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          disabled={busy}
          rows={4}
        />
      ) : (
        <Input
          label={node.placeholder ?? node.label}
          hideLabel
          aria-label={node.placeholder}
          placeholder={node.placeholder}
          maxLength={node.maxLength}
          value={value}
          onChange={(value) => setValue(value)}
          disabled={busy}
        />
      )}
      <Tooltip content={node.label}>
        <Button
          type="submit"
          aria-label={node.label}
          disabled={busy || !value.trim()}
        >
          {node.submitIcon === "send" ? <Send size={14} /> : node.label}
        </Button>
      </Tooltip>
    </form>
  );
}
