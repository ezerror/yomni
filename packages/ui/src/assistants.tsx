"use client";

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  Bot,
  Brain,
  Folder,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Plus,
  Settings,
  Trash2,
} from "./icons.js";
import { Dialog, DialogNotice } from "./dialog.js";
import {
  Button,
  IconButton,
  Input,
  Select,
  Textarea,
  ToggleRow,
} from "./primitives.js";
import { Tooltip } from "./tooltip.js";
import { cx, useUi } from "./provider.js";

export type AssistantMode = "project" | "assistant";

export interface AssistantModeSwitchLabels {
  label: string;
  project: string;
  assistant: string;
}

export interface AssistantModeSwitchProps {
  value: AssistantMode;
  onChange: (value: AssistantMode) => void;
  labels?: Partial<AssistantModeSwitchLabels>;
  className?: string;
}

export function AssistantModeSwitch({
  value,
  onChange,
  labels,
  className,
}: AssistantModeSwitchProps) {
  const copy = {
    label: "Workspace mode",
    project: "Projects",
    assistant: "Assistants",
    ...labels,
  };
  return (
    <Select
      label={copy.label}
      value={value}
      onValueChange={(next) => {
        if (next === "project" || next === "assistant") onChange(next);
      }}
      width="compact"
      className={cx("mu-assistant-mode-switch", className)}
      options={[
        { value: "project", label: copy.project, icon: <Folder size={15} /> },
        { value: "assistant", label: copy.assistant, icon: <Bot size={15} /> },
      ]}
    />
  );
}

export interface AssistantListItem {
  id: string;
  name: string;
  description?: string;
  avatar?: ReactNode;
}

export interface AssistantListConversation {
  id: string;
  title: string;
}

export interface AssistantListLabels {
  title: string;
  create: string;
  empty: string;
  loading: string;
  retry: string;
  profile: string;
  newConversation: string;
  conversations: string;
  emptyConversations: string;
  showMore: string;
  showLess: string;
}

export interface AssistantListProps {
  items: readonly AssistantListItem[];
  activeId?: string | null | undefined;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onOpenProfile?: ((id: string) => void) | undefined;
  onNewConversation?: ((assistantId: string) => void) | undefined;
  conversations?: readonly AssistantListConversation[] | undefined;
  activeConversationId?: string | null | undefined;
  onSelectConversation?: ((id: string) => void) | undefined;
  conversationsLoading?: boolean | undefined;
  conversationsError?: string | undefined;
  onRetryConversations?: (() => void) | undefined;
  labels?: Partial<AssistantListLabels>;
  busy?: boolean;
  loading?: boolean;
  error?: string | undefined;
  onRetry?: (() => void) | undefined;
  className?: string;
}

export function AssistantList({
  items,
  activeId,
  onSelect,
  onCreate,
  onOpenProfile,
  onNewConversation,
  conversations = [],
  activeConversationId,
  onSelectConversation,
  conversationsLoading,
  conversationsError,
  onRetryConversations,
  labels,
  busy,
  loading,
  error,
  onRetry,
  className,
}: AssistantListProps) {
  const copy = {
    title: "Assistants",
    create: "New assistant",
    empty: "No assistants yet",
    loading: "Loading…",
    retry: "Retry",
    profile: "Assistant profile",
    newConversation: "New chat",
    conversations: "Chats",
    emptyConversations: "No chats yet",
    showMore: "Show more",
    showLess: "Show less",
    ...labels,
  };
  const [showAll, setShowAll] = useState(false);
  const activeConversationIndex = conversations.findIndex(
    (item) => item.id === activeConversationId,
  );
  useEffect(() => setShowAll(false), [activeId]);
  useEffect(() => {
    if (activeConversationIndex >= 8) setShowAll(true);
  }, [activeId, activeConversationIndex]);
  const visibleConversations = showAll
    ? conversations
    : conversations.slice(0, 8);
  return (
    <nav
      className={cx("mu-assistant-list", className)}
      aria-label={copy.title}
      aria-busy={busy || loading || undefined}
    >
      <div className="mu-assistant-list-heading">
        <span>{copy.title}</span>
        <Tooltip content={copy.create}>
          <IconButton
            variant="quiet"
            size="icon"
            aria-label={copy.create}
            onClick={onCreate}
            disabled={busy}
          >
            <Plus size={15} />
          </IconButton>
        </Tooltip>
      </div>
      <div className="mu-assistant-list-items">
        {error && (
          <div className="mu-assistant-list-error" role="alert">
            <span>{error}</span>
            {onRetry && (
              <Button
                variant="quiet"
                onClick={onRetry}
                disabled={busy || loading}
              >
                {copy.retry}
              </Button>
            )}
          </div>
        )}
        {items.map((item) => (
          <div key={item.id} className="mu-assistant-contact">
            <div
              className="mu-assistant-contact-heading"
              data-actions={
                Number(!!onNewConversation) + Number(!!onOpenProfile)
              }
            >
              <Button
                variant="quiet"
                className="mu-assistant-list-item"
                aria-current={item.id === activeId ? "page" : undefined}
                onClick={() => onSelect(item.id)}
              >
                <span className="mu-assistant-avatar" aria-hidden="true">
                  {item.avatar ?? <Bot size={17} />}
                </span>
                <span className="mu-assistant-list-copy">
                  <span>{item.name}</span>
                  {item.description && <small>{item.description}</small>}
                </span>
              </Button>
              <div className="mu-assistant-contact-actions">
                {onNewConversation && (
                  <Tooltip content={copy.newConversation}>
                    <IconButton
                      variant="quiet"
                      size="icon"
                      className={
                        item.id === activeId
                          ? "mu-assistant-new-chat-active"
                          : undefined
                      }
                      aria-label={`${copy.newConversation}: ${item.name}`}
                      disabled={busy}
                      onClick={() => onNewConversation(item.id)}
                    >
                      <MessageSquarePlus size={14} />
                    </IconButton>
                  </Tooltip>
                )}
                {onOpenProfile && (
                  <Tooltip content={copy.profile}>
                    <IconButton
                      variant="quiet"
                      size="icon"
                      aria-label={`${copy.profile}: ${item.name}`}
                      onClick={() => onOpenProfile(item.id)}
                    >
                      <Settings size={14} />
                    </IconButton>
                  </Tooltip>
                )}
              </div>
            </div>
            {item.id === activeId && onSelectConversation && (
              <div
                className="mu-assistant-conversations"
                role="group"
                aria-label={`${copy.conversations}: ${item.name}`}
                aria-busy={conversationsLoading || undefined}
              >
                {conversationsError && (
                  <div
                    className="mu-assistant-conversations-status"
                    role="alert"
                  >
                    <span>{conversationsError}</span>
                    {onRetryConversations && (
                      <Button
                        variant="quiet"
                        size="small"
                        disabled={conversationsLoading}
                        onClick={onRetryConversations}
                      >
                        {copy.retry}
                      </Button>
                    )}
                  </div>
                )}
                {visibleConversations.map((conversation) => (
                  <Tooltip
                    key={conversation.id}
                    content={conversation.title || copy.newConversation}
                  >
                    <Button
                      variant="quiet"
                      className="mu-assistant-conversation"
                      aria-current={
                        conversation.id === activeConversationId
                          ? "page"
                          : undefined
                      }
                      onClick={() => onSelectConversation(conversation.id)}
                    >
                      <MessageSquare size={13} />
                      <span>{conversation.title || copy.newConversation}</span>
                    </Button>
                  </Tooltip>
                ))}
                {!conversations.length && !conversationsError && (
                  <span
                    className="mu-assistant-conversations-status"
                    role="status"
                  >
                    {conversationsLoading
                      ? copy.loading
                      : copy.emptyConversations}
                  </span>
                )}
                {conversations.length > 8 && (
                  <Button
                    variant="quiet"
                    size="small"
                    className="mu-assistant-conversations-more"
                    onClick={() => setShowAll((value) => !value)}
                  >
                    {showAll ? copy.showLess : copy.showMore}
                  </Button>
                )}
              </div>
            )}
          </div>
        ))}
        {!items.length && !error && (
          <div className="mu-assistant-empty" role="status">
            {loading ? copy.loading : copy.empty}
          </div>
        )}
      </div>
    </nav>
  );
}

export interface AssistantSettingsValue {
  name: string;
  prompt: string;
  memoryEnabled: boolean;
}

export interface AssistantSettingsLabels {
  title: string;
  name: string;
  prompt: string;
  memoryEnabled: string;
  cancel: string;
  save: string;
  saveFailed: string;
}

export interface AssistantSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: AssistantSettingsValue;
  onSave: (value: AssistantSettingsValue) => void | Promise<void>;
  busy?: boolean;
  labels?: Partial<AssistantSettingsLabels>;
  modelControl?: ReactNode;
  toolsControl?: ReactNode;
  childrenControl?: ReactNode;
}

export function AssistantSettingsDialog({
  open,
  onOpenChange,
  value,
  onSave,
  busy,
  labels,
  modelControl,
  toolsControl,
  childrenControl,
}: AssistantSettingsDialogProps) {
  const copy = {
    title: "Assistant settings",
    name: "Name",
    prompt: "Standing instructions",
    memoryEnabled: "Long-term memory",
    cancel: "Cancel",
    save: "Save",
    saveFailed: "Couldn't save the assistant. Try again.",
    ...labels,
  };
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const formId = useId();
  const locked = Boolean(busy || saving);
  useEffect(() => {
    if (open) {
      setDraft({
        name: value.name,
        prompt: value.prompt,
        memoryEnabled: value.memoryEnabled,
      });
      setFailed(false);
    }
  }, [open, value.name, value.prompt, value.memoryEnabled]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || !draft.name.trim()) return;
    setSaving(true);
    setFailed(false);
    try {
      await onSave({ ...draft, name: draft.name.trim() });
      onOpenChange(false);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!locked) onOpenChange(next);
      }}
      title={copy.title}
      icon={<Bot size={16} />}
      size="form"
      className="mu-assistant-dialog mu-assistant-settings-dialog"
      footer={
        <>
          <Button
            variant="quiet"
            size="small"
            onClick={() => onOpenChange(false)}
            disabled={locked}
          >
            {copy.cancel}
          </Button>
          <Button
            type="submit"
            form={formId}
            size="small"
            disabled={locked || !draft.name.trim()}
            loading={saving}
          >
            {copy.save}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="mu-assistant-settings-form"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <Input
          label={copy.name}
          value={draft.name}
          onChange={(name) => setDraft((current) => ({ ...current, name }))}
          maxLength={120}
          disabled={locked}
          autoComplete="off"
          required
        />
        {modelControl}
        <Textarea
          label={copy.prompt}
          value={draft.prompt}
          onChange={(event) => {
            const prompt = event.currentTarget.value;
            setDraft((current) => ({ ...current, prompt }));
          }}
          maxLength={32_000}
          rows={6}
          disabled={locked}
        />
        {toolsControl}
        {childrenControl}
        <ToggleRow
          label={copy.memoryEnabled}
          checked={draft.memoryEnabled}
          onCheckedChange={(memoryEnabled) =>
            setDraft((current) => ({ ...current, memoryEnabled }))
          }
          disabled={locked}
        />
        {failed && <DialogNotice tone="error">{copy.saveFailed}</DialogNotice>}
      </form>
    </Dialog>
  );
}

export type AssistantMemoryKind = "preference" | "fact" | "note";

export interface AssistantMemoryEntry {
  id: string;
  text: string;
  kind: AssistantMemoryKind;
  updatedAt: string;
}

export interface AssistantMemoryInput {
  id?: string;
  text: string;
  kind: AssistantMemoryKind;
}

export interface AssistantMemoryLabels {
  title: string;
  add: string;
  edit: string;
  remove: string;
  text: string;
  kind: string;
  empty: string;
  cancel: string;
  save: string;
  close: string;
  saveFailed: string;
  deleteFailed: string;
  kinds: readonly { value: AssistantMemoryKind; label: string }[];
}

export interface AssistantMemoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: readonly AssistantMemoryEntry[];
  onSave: (value: AssistantMemoryInput) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  busy?: boolean;
  labels?: Partial<AssistantMemoryLabels>;
}

export interface AssistantMemoryEditorProps
  extends Omit<AssistantMemoryDialogProps, "open" | "onOpenChange"> {
  resetKey?: string;
}

export function AssistantMemoryEditor({
  entries,
  onSave,
  onDelete,
  busy,
  labels,
  resetKey,
}: AssistantMemoryEditorProps) {
  const copy: AssistantMemoryLabels = {
    title: "Assistant memory",
    add: "Add memory",
    edit: "Edit memory",
    remove: "Remove memory",
    text: "Memory",
    kind: "Type",
    empty: "No memories yet",
    cancel: "Cancel",
    save: "Save",
    close: "Close",
    saveFailed: "Couldn't save this memory. Try again.",
    deleteFailed: "Couldn't remove this memory. Try again.",
    kinds: [
      { value: "fact", label: "Fact" },
      { value: "preference", label: "Preference" },
      { value: "note", label: "Note" },
    ],
    ...labels,
  };
  const { locale } = useUi();
  const [draft, setDraft] = useState<AssistantMemoryInput | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [failure, setFailure] = useState<"save" | "delete" | null>(null);
  const locked = Boolean(busy || working);
  const formId = useId();
  useEffect(() => {
    setDraft(null);
    setFailure(null);
  }, [resetKey]);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (locked || !draft?.text.trim()) return;
    setWorking("save");
    setFailure(null);
    try {
      await onSave({ ...draft, text: draft.text.trim() });
      setDraft(null);
    } catch {
      setFailure("save");
    } finally {
      setWorking(null);
    }
  }
  async function remove(id: string) {
    if (locked) return;
    setWorking(id);
    setFailure(null);
    try {
      await onDelete(id);
      if (draft?.id === id) setDraft(null);
    } catch {
      setFailure("delete");
    } finally {
      setWorking(null);
    }
  }
  const kinds =
    draft && !copy.kinds.some((item) => item.value === draft.kind)
      ? [...copy.kinds, { value: draft.kind, label: draft.kind }]
      : copy.kinds;
  return (
    <div className="mu-assistant-memory" aria-busy={locked || undefined}>
      <AssistantProfileActions>
        <Button
          size="small"
          variant="quiet"
          disabled={locked}
          onClick={() => {
            setDraft({ text: "", kind: copy.kinds[0]?.value ?? "fact" });
            setFailure(null);
          }}
        >
          <Plus size={14} />
          {copy.add}
        </Button>
      </AssistantProfileActions>
      {draft && (
        <form
          id={formId}
          className="mu-assistant-memory-editor"
          onSubmit={(event) => {
            void save(event);
          }}
        >
          <Textarea
            label={copy.text}
            value={draft.text}
            onChange={(event) => {
              const text = event.currentTarget.value;
              setDraft((current) => current && { ...current, text });
            }}
            rows={3}
            disabled={locked}
            maxLength={8_000}
          />
          <div className="mu-assistant-memory-editor-footer">
            <Select
              label={copy.kind}
              value={draft.kind}
              onValueChange={(kind) => {
                if (kind === "fact" || kind === "preference" || kind === "note")
                  setDraft((current) => current && { ...current, kind });
              }}
              options={kinds}
              width="compact"
              disabled={locked}
            />
            <div>
              <Button
                variant="quiet"
                size="small"
                disabled={locked}
                onClick={() => {
                  setDraft(null);
                  setFailure(null);
                }}
              >
                {copy.cancel}
              </Button>
              <Button
                type="submit"
                size="small"
                loading={working === "save"}
                disabled={locked || !draft.text.trim()}
              >
                {copy.save}
              </Button>
            </div>
          </div>
        </form>
      )}
      {failure && (
        <DialogNotice tone="error">
          {failure === "save" ? copy.saveFailed : copy.deleteFailed}
        </DialogNotice>
      )}
      <div className="mu-assistant-memory-entries">
        {entries.map((entry) => {
          const date = new Date(entry.updatedAt);
          const dateLabel = Number.isNaN(date.getTime())
            ? ""
            : date.toLocaleDateString(locale);
          const kindLabel =
            copy.kinds.find((item) => item.value === entry.kind)?.label ??
            entry.kind;
          return (
            <article key={entry.id} className="mu-assistant-memory-entry">
              <div className="mu-assistant-memory-copy">
                <p>{entry.text}</p>
                <div className="mu-assistant-memory-meta">
                  <span>{kindLabel}</span>
                  {dateLabel && (
                    <time dateTime={entry.updatedAt}>{dateLabel}</time>
                  )}
                </div>
              </div>
              <div className="mu-assistant-memory-actions">
                <Tooltip content={copy.edit}>
                  <IconButton
                    variant="quiet"
                    size="icon"
                    aria-label={copy.edit}
                    disabled={locked}
                    onClick={() => {
                      setDraft({
                        id: entry.id,
                        text: entry.text,
                        kind: entry.kind,
                      });
                      setFailure(null);
                    }}
                  >
                    <Pencil size={14} />
                  </IconButton>
                </Tooltip>
                <Tooltip content={copy.remove}>
                  <IconButton
                    variant="quiet"
                    size="icon"
                    aria-label={copy.remove}
                    disabled={locked}
                    loading={working === entry.id}
                    onClick={() => {
                      void remove(entry.id);
                    }}
                  >
                    <Trash2 size={14} />
                  </IconButton>
                </Tooltip>
              </div>
            </article>
          );
        })}
        {!entries.length && !draft && (
          <div className="mu-assistant-empty" role="status">
            {copy.empty}
          </div>
        )}
      </div>
    </div>
  );
}

export function AssistantMemoryDialog({
  open,
  onOpenChange,
  ...props
}: AssistantMemoryDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={props.labels?.title ?? "Assistant memory"}
      icon={<Brain size={16} />}
      size="form"
      className="mu-assistant-dialog mu-assistant-memory-dialog"
      footer={
        <Button
          variant="quiet"
          size="small"
          onClick={() => onOpenChange(false)}
        >
          {props.labels?.close ?? "Close"}
        </Button>
      }
    >
      <AssistantMemoryEditor {...props} resetKey={String(open)} />
    </Dialog>
  );
}

export interface AssistantProfileSection {
  id: string;
  label: string;
  icon?: ReactNode;
  count?: number;
}

export interface AssistantProfileLayoutProps {
  contentWidth?: number | undefined;
  name: string;
  avatar?: ReactNode;
  sections: readonly AssistantProfileSection[];
  activeSection: string;
  onSectionChange: (id: string) => void;
  onBack: () => void;
  actions?: ReactNode;
  children: ReactNode;
  labels?: Partial<{ title: string; navigation: string; back: string }>;
}

const AssistantProfileActionTarget = createContext<
  HTMLDivElement | null | undefined
>(undefined);

/** Pages keep ownership of their actions while the shared layout places them. */
export function AssistantProfileActions({ children }: { children: ReactNode }) {
  const target = useContext(AssistantProfileActionTarget);
  const content = (
    <div className="mu-assistant-profile-actions">{children}</div>
  );
  return target === undefined
    ? content
    : target
      ? createPortal(content, target)
      : null;
}

/** A secondary navigation column with a single, independently scrolling content page. */
export function AssistantProfileLayout({
  contentWidth,
  name,
  avatar,
  sections,
  activeSection,
  onSectionChange,
  onBack,
  actions,
  children,
  labels,
}: AssistantProfileLayoutProps) {
  const copy = {
    title: "Assistant profile",
    navigation: "Assistant profile sections",
    back: "Back to chat",
    ...labels,
  };
  const current = sections.find((section) => section.id === activeSection);
  const [actionTarget, setActionTarget] = useState<HTMLDivElement | null>(null);
  return (
    <AssistantProfileActionTarget.Provider value={actionTarget}>
      <section
        className="mu-assistant-profile"
        style={
          contentWidth
            ? ({
                "--mu-assistant-profile-content-width": `${contentWidth}px`,
              } as React.CSSProperties)
            : undefined
        }
        role="region"
        aria-label={copy.title}
      >
        <aside className="mu-assistant-profile-sidebar">
          <Button
            variant="quiet"
            size="small"
            className="mu-assistant-profile-back"
            onClick={onBack}
          >
            <ArrowLeft size={14} />
            {copy.back}
          </Button>
          <div className="mu-assistant-profile-identity">
            <span className="mu-assistant-avatar">
              {avatar ?? <Bot size={24} />}
            </span>
            <strong>{name}</strong>
          </div>
          <nav aria-label={copy.navigation}>
            {sections.map((section) => (
              <Button
                key={section.id}
                variant="quiet"
                aria-current={section.id === activeSection ? "page" : undefined}
                onClick={() => onSectionChange(section.id)}
              >
                {section.icon}
                <span>{section.label}</span>
                {section.count !== undefined && <small>{section.count}</small>}
              </Button>
            ))}
          </nav>
        </aside>
        <div className="mu-assistant-profile-main">
          <header className="mu-assistant-profile-header">
            <div className="mu-assistant-profile-header-content">
              <h1>{current?.label ?? copy.title}</h1>
              <div ref={setActionTarget}>{actions}</div>
            </div>
          </header>
          <div className="mu-assistant-profile-content">{children}</div>
        </div>
      </section>
    </AssistantProfileActionTarget.Provider>
  );
}

export function AssistantProfileForm({
  value,
  onSave,
  busy,
  labels,
  modelControl,
}: {
  value: AssistantSettingsValue;
  onSave: (value: AssistantSettingsValue) => void | Promise<void>;
  busy?: boolean;
  labels?: Partial<AssistantSettingsLabels>;
  modelControl?: ReactNode;
}) {
  const copy = {
    name: "Name",
    prompt: "Standing instructions",
    memoryEnabled: "Long-term memory",
    save: "Save",
    saveFailed: "Couldn't save the assistant. Try again.",
    ...labels,
  };
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setDraft(value);
    setFailed(false);
  }, [value]);
  return (
    <form
      className="mu-assistant-profile-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (saving || busy || !draft.name.trim()) return;
        setSaving(true);
        setFailed(false);
        void Promise.resolve()
          .then(() => onSave({ ...draft, name: draft.name.trim() }))
          .catch(() => setFailed(true))
          .finally(() => setSaving(false));
      }}
    >
      <Input
        label={copy.name}
        value={draft.name}
        onChange={(name) => setDraft((current) => ({ ...current, name }))}
        maxLength={120}
        required
        disabled={busy || saving}
        autoComplete="off"
      />
      {modelControl}
      <Textarea
        label={copy.prompt}
        value={draft.prompt}
        onChange={(event) => {
          const prompt = event.currentTarget.value;
          setDraft((current) => ({ ...current, prompt }));
        }}
        maxLength={32000}
        rows={9}
        disabled={busy || saving}
      />
      <ToggleRow
        label={copy.memoryEnabled}
        checked={draft.memoryEnabled}
        onCheckedChange={(memoryEnabled) =>
          setDraft((current) => ({ ...current, memoryEnabled }))
        }
        disabled={busy || saving}
      />
      {failed && <DialogNotice tone="error">{copy.saveFailed}</DialogNotice>}
      <div className="mu-assistant-profile-form-actions">
        <Button
          type="submit"
          size="small"
          disabled={busy || saving || !draft.name.trim()}
          loading={saving}
        >
          {copy.save}
        </Button>
      </div>
    </form>
  );
}

export function AssistantOverviewPanel({
  title = "Overview",
  actions,
  children,
  footer,
}: {
  title?: string;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <aside className="mu-assistant-overview" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <div>{actions}</div>
      </header>
      <div className="mu-assistant-overview-content">{children}</div>
      {footer && <footer>{footer}</footer>}
    </aside>
  );
}

export interface AssistantTaskListItem {
  id: string;
  title: string;
  status: string;
  detail?: string;
  result?: string;
  stoppable?: boolean;
}

export function AssistantTaskList({
  items,
  onStop,
  onOpen,
  busy,
  labels,
}: {
  items: readonly AssistantTaskListItem[];
  onStop?: ((id: string) => void) | undefined;
  onOpen?: ((id: string) => void) | undefined;
  busy?: boolean;
  labels?: Partial<{
    empty: string;
    stop: string;
    open: string;
    result: string;
    hideResult: string;
  }>;
}) {
  const copy = {
    empty: "No tasks yet",
    stop: "Stop task",
    open: "Open task",
    result: "View result",
    hideResult: "Hide result",
    ...labels,
  };
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  return (
    <div className="mu-assistant-task-list" role="list">
      {items.map((item) => (
        <article
          key={item.id}
          role="listitem"
          className="mu-assistant-task-item"
        >
          <div className="mu-assistant-task-heading">
            <strong>{item.title}</strong>
            <span>{item.status}</span>
          </div>
          {item.detail && <small>{item.detail}</small>}
          {item.result && expanded.has(item.id) && <p>{item.result}</p>}
          {(onOpen || item.result || (item.stoppable && onStop)) && (
            <div className="mu-assistant-task-actions">
              {item.result && (
                <Button
                  variant="quiet"
                  size="small"
                  aria-expanded={expanded.has(item.id)}
                  onClick={() =>
                    setExpanded((current) => {
                      const next = new Set(current);
                      if (next.has(item.id)) next.delete(item.id);
                      else next.add(item.id);
                      return next;
                    })
                  }
                >
                  {expanded.has(item.id) ? copy.hideResult : copy.result}
                </Button>
              )}
              {onOpen && (
                <Button
                  variant="quiet"
                  size="small"
                  aria-label={copy.open}
                  disabled={busy}
                  onClick={() => onOpen(item.id)}
                >
                  {copy.open}
                </Button>
              )}
              {item.stoppable && onStop && (
                <Button
                  variant="quiet"
                  size="small"
                  aria-label={copy.stop}
                  disabled={busy}
                  onClick={() => onStop(item.id)}
                >
                  {copy.stop}
                </Button>
              )}
            </div>
          )}
        </article>
      ))}
      {!items.length && (
        <div className="mu-assistant-empty" role="status">
          {copy.empty}
        </div>
      )}
    </div>
  );
}
