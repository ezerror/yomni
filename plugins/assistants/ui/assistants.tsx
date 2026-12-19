import * as React from "react";
import { AnimatedSidebarGroup } from "@yomni/ui/animated-sidebar";
("use client");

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
  Users,
  Brain,
  Folder,
  MessageSquare,
  Pencil,
  Plus,
  Settings,
  SquarePen,
  Trash2,
} from "@yomni/ui/icons";
import {
  Menu,
  SidebarOverflowTitle,
  type MenuItem,
  Dialog,
  DialogNotice,
} from "@yomni/ui";
import {
  Button,
  IconButton,
  Input,
  Select,
  Textarea,
  ToggleRow,
} from "@yomni/ui";
import { Tooltip } from "@yomni/ui";
import { cx, useUi } from "@yomni/ui";
import { AssistantAvatarPicker } from "@yomni/ui";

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
    assistant: "Companions",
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
      className={cx("yomni-assistant-mode-switch", className)}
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
  actions: string;
}

export interface AssistantListProps {
  actions?: ReactNode;
  groups?: ReactNode;
  storageKey?: string;
  initiallyActive?: boolean;
  reveal?: { id: string; key: number } | undefined;
  itemMenu?: (id: string) => readonly MenuItem[];
  renderConversations?: (id: string) => ReactNode;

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
  actions,
  groups,
  storageKey,
  initiallyActive,
  reveal,
  itemMenu,
  renderConversations,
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
    actions: "Companion actions",
    title: "Companions",
    create: "New companion",
    empty: "No companions yet",
    loading: "Loading…",
    retry: "Retry",
    profile: "Companion profile",
    newConversation: "New chat",
    conversations: "Chats",
    emptyConversations: "No chats yet",
    showMore: "Show more",
    showLess: "Show less",
    ...labels,
  };
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(storageKey ?? "") ?? "{}");
    } catch {
      return {};
    }
  });
  const toggle = (id: string, expandOnly: boolean) =>
    setCollapsed((previous) => {
      const nextCollapsed = !expandOnly && !previous[id];
      if (Boolean(previous[id]) === nextCollapsed) return previous;
      const next = { ...previous, [id]: nextCollapsed };
      if (storageKey) localStorage.setItem(storageKey, JSON.stringify(next));
      return next;
    });
  useEffect(() => {
    if (!reveal) return;
    setCollapsed((previous) => {
      const next = { ...previous, [reveal.id]: false };
      if (storageKey) localStorage.setItem(storageKey, JSON.stringify(next));
      return next;
    });
  }, [reveal?.id, reveal?.key, storageKey]);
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
      className={cx("yomni-assistant-list", className)}
      aria-label={copy.title}
      aria-busy={busy || loading || undefined}
    >
      <AnimatedSidebarGroup
        className="workspace-sidebar-group"
        label={copy.title}
        defaultOpen={Boolean(initiallyActive || activeId || error || groups)}
        labelContent={
          <span className="yomni-bot-switcher">
            <Users size={15} />{copy.title}
            <span className="yomni-bot-stack" aria-hidden="true">
              {items.slice(0, 3).map(item => <span key={item.id}>{item.avatar ?? <Bot size={15}/>}</span>)}
            </span>
          </span>
        }
        collapsible
        actions={
          actions ?? (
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
          )
        }
      >
        <div className="yomni-assistant-list-items">
          {error && (
            <div className="yomni-assistant-list-error" role="alert">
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
            <div key={item.id} className="yomni-assistant-contact">
              <Menu
                label={`${copy.actions}: ${item.name}`}
                items={
                  itemMenu?.(item.id) ??
                  (onOpenProfile
                    ? [{ label: copy.profile, icon: Settings, onSelect: () => onOpenProfile(item.id) }]
                    : [])
                }
                className="yomni-assistant-contact-heading yomni-sidebar-group-row yomni-sidebar-title-row"
              >
                <button
                  type="button"
                  className="yomni-assistant-list-item yomni-sidebar-group-button"
                  aria-current={item.id === activeId ? "page" : undefined}
                  aria-expanded={renderConversations || onSelectConversation ? !collapsed[item.id] : undefined}
                  onClick={() => {
                    toggle(item.id, item.id !== activeId);
                    onSelect(item.id);
                  }}
                >
                  <span className="yomni-assistant-avatar" aria-hidden="true">
                    {item.avatar ?? <Bot size={16} />}
                  </span>
                  <span className="yomni-assistant-list-copy">
                    <SidebarOverflowTitle>{item.name}</SidebarOverflowTitle>
                    {item.description && <small>{item.description}</small>}
                  </span>
                </button>
                {onNewConversation && (
                  <Tooltip content={copy.newConversation}>
                    <button
                      type="button"
                      className="yomni-sidebar-group-action"
                      aria-label={`${copy.newConversation}: ${item.name}`}
                      disabled={busy}
                      onClick={() => onNewConversation(item.id)}
                    >
                      <SquarePen size={15} aria-hidden="true" />
                    </button>
                  </Tooltip>
                )}
              </Menu>
              {!collapsed[item.id] && renderConversations ? (
                <div className="yomni-assistant-conversations">
                  {renderConversations(item.id)}
                </div>
              ) : (
                !collapsed[item.id] &&
                item.id === activeId &&
                onSelectConversation && (
                  <div
                    className="yomni-assistant-conversations"
                    role="group"
                    aria-label={`${copy.conversations}: ${item.name}`}
                    aria-busy={conversationsLoading || undefined}
                  >
                    {conversationsError && (
                      <div
                        className="yomni-assistant-conversations-status"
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
                          className="yomni-assistant-conversation"
                          aria-current={
                            conversation.id === activeConversationId
                              ? "page"
                              : undefined
                          }
                          onClick={() => onSelectConversation(conversation.id)}
                        >
                          <MessageSquare size={13} />
                          <span>
                            {conversation.title || copy.newConversation}
                          </span>
                        </Button>
                      </Tooltip>
                    ))}
                    {!conversations.length && !conversationsError && (
                      <span
                        className="yomni-assistant-conversations-status"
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
                        className="yomni-assistant-conversations-more"
                        onClick={() => setShowAll((value) => !value)}
                      >
                        {showAll ? copy.showLess : copy.showMore}
                      </Button>
                    )}
                  </div>
                )
              )}
            </div>
          ))}
          {groups}
        </div>
      </AnimatedSidebarGroup>
    </nav>
  );
}

export interface AssistantSettingsValue {
  name: string;
  avatar?: string;
  prompt: string;
  memoryEnabled: boolean;
}

export interface AssistantSettingsLabels {
  title: string;
  name: string;
  avatar: string;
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
    title: "Companion settings",
    name: "Name",
    prompt: "Standing instructions",
    memoryEnabled: "Long-term memory",
    cancel: "Cancel",
    save: "Save",
    saveFailed: "Couldn't save the companion. Try again.",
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
        ...(value.avatar !== undefined ? { avatar: value.avatar } : {}),
        prompt: value.prompt,
        memoryEnabled: value.memoryEnabled,
      });
      setFailed(false);
    }
  }, [open, value.name, value.avatar, value.prompt, value.memoryEnabled]);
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
      className="yomni-assistant-dialog yomni-assistant-settings-dialog"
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
        className="yomni-assistant-settings-form"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <div className="yomni-assistant-identity-editor">
          <AssistantAvatarPicker
            value={draft.avatar}
            label={labels?.avatar}
            disabled={locked}
            onChange={(avatar) =>
              setDraft((current) => ({ ...current, avatar }))
            }
          />
          <Input
            label={copy.name}
            value={draft.name}
            onChange={(name) => setDraft((current) => ({ ...current, name }))}
            disabled={locked}
            autoComplete="off"
            required
          />
        </div>
        {modelControl}
        <Textarea
          label={copy.prompt}
          value={draft.prompt}
          onChange={(event) => {
            const prompt = event.currentTarget.value;
            setDraft((current) => ({ ...current, prompt }));
          }}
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
    title: "Companion memory",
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
    <div className="yomni-assistant-memory" aria-busy={locked || undefined}>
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
          className="yomni-assistant-memory-editor"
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
          <div className="yomni-assistant-memory-editor-footer">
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
      <div className="yomni-assistant-memory-entries">
        {entries.map((entry) => {
          const date = new Date(entry.updatedAt);
          const dateLabel = Number.isNaN(date.getTime())
            ? ""
            : date.toLocaleDateString(locale);
          const kindLabel =
            copy.kinds.find((item) => item.value === entry.kind)?.label ??
            entry.kind;
          return (
            <article key={entry.id} className="yomni-assistant-memory-entry">
              <div className="yomni-assistant-memory-copy">
                <p>{entry.text}</p>
                <div className="yomni-assistant-memory-meta">
                  <span>{kindLabel}</span>
                  {dateLabel && (
                    <time dateTime={entry.updatedAt}>{dateLabel}</time>
                  )}
                </div>
              </div>
              <div className="yomni-assistant-memory-actions">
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
          <div className="yomni-assistant-empty" role="status">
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
      title={props.labels?.title ?? "Companion memory"}
      icon={<Brain size={16} />}
      size="form"
      className="yomni-assistant-dialog yomni-assistant-memory-dialog"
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
    <div className="yomni-assistant-profile-actions">{children}</div>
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
    title: "Companion profile",
    navigation: "Companion profile sections",
    back: "Back to chat",
    ...labels,
  };
  const current = sections.find((section) => section.id === activeSection);
  const [actionTarget, setActionTarget] = useState<HTMLDivElement | null>(null);
  return (
    <AssistantProfileActionTarget.Provider value={actionTarget}>
      <section
        className="yomni-assistant-profile"
        style={
          contentWidth
            ? ({
                "--yomni-assistant-profile-content-width": `${contentWidth}px`,
              } as React.CSSProperties)
            : undefined
        }
        role="region"
        aria-label={copy.title}
      >
        <aside className="yomni-assistant-profile-sidebar">
          <Button
            variant="quiet"
            size="small"
            className="yomni-assistant-profile-back"
            onClick={onBack}
          >
            <ArrowLeft size={14} />
            {copy.back}
          </Button>
          <div className="yomni-assistant-profile-identity">
            <span className="yomni-assistant-avatar">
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
        <div className="yomni-assistant-profile-main">
          <header className="yomni-assistant-profile-header">
            <div className="yomni-assistant-profile-header-content">
              <h1>{current?.label ?? copy.title}</h1>
              <div ref={setActionTarget}>{actions}</div>
            </div>
          </header>
          <div className="yomni-assistant-profile-content">{children}</div>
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
    saveFailed: "Couldn't save the companion. Try again.",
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
      className="yomni-assistant-profile-form"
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
      <div className="yomni-assistant-identity-editor">
        <AssistantAvatarPicker
          value={draft.avatar}
          label={labels?.avatar}
          disabled={busy || saving}
          onChange={(avatar) => setDraft((current) => ({ ...current, avatar }))}
        />
        <Input
          label={copy.name}
          value={draft.name}
          onChange={(name) => setDraft((current) => ({ ...current, name }))}
          required
          disabled={busy || saving}
          autoComplete="off"
        />
      </div>
      {modelControl}
      <Textarea
        label={copy.prompt}
        value={draft.prompt}
        onChange={(event) => {
          const prompt = event.currentTarget.value;
          setDraft((current) => ({ ...current, prompt }));
        }}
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
      <div className="yomni-assistant-profile-form-actions">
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
    <aside className="yomni-assistant-overview" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <div>{actions}</div>
      </header>
      <div className="yomni-assistant-overview-content">{children}</div>
      {footer && <footer>{footer}</footer>}
    </aside>
  );
}
