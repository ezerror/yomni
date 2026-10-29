"use client";

import {
  useEffect,
  useId,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Bot, Brain, Folder, Pencil, Plus, Trash2 } from "./icons.js";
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
}

export interface AssistantListLabels {
  title: string;
  create: string;
  empty: string;
  loading: string;
  retry: string;
}

export interface AssistantListProps {
  items: readonly AssistantListItem[];
  activeId?: string | null | undefined;
  onSelect: (id: string) => void;
  onCreate: () => void;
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
    ...labels,
  };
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
          <Button
            key={item.id}
            variant="quiet"
            className="mu-assistant-list-item"
            aria-current={item.id === activeId ? "page" : undefined}
            onClick={() => onSelect(item.id)}
          >
            <Bot size={15} aria-hidden="true" />
            <span className="mu-assistant-list-copy">
              <span>{item.name}</span>
              {item.description && <small>{item.description}</small>}
            </span>
          </Button>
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

export function AssistantMemoryDialog({
  open,
  onOpenChange,
  entries,
  onSave,
  onDelete,
  busy,
  labels,
}: AssistantMemoryDialogProps) {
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
    if (open) {
      setDraft(null);
      setFailure(null);
    }
  }, [open]);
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
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!locked) onOpenChange(next);
      }}
      title={copy.title}
      icon={<Brain size={16} />}
      size="form"
      className="mu-assistant-dialog mu-assistant-memory-dialog"
      footer={
        <Button
          variant="quiet"
          size="small"
          disabled={locked}
          onClick={() => onOpenChange(false)}
        >
          {copy.close}
        </Button>
      }
    >
      <div className="mu-assistant-memory" aria-busy={locked || undefined}>
        <div className="mu-assistant-memory-toolbar">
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
        </div>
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
                  if (
                    kind === "fact" ||
                    kind === "preference" ||
                    kind === "note"
                  )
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
    </Dialog>
  );
}
