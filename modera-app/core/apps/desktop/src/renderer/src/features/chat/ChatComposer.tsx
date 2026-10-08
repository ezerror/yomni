import { Tooltip } from "@modera/ui";
import { ChatAttachments, ChatToolbarButton, PromptInputSurface, PromptInputTextarea, PromptInputToolbar, PromptInputActions, PromptInputSubmit } from "@modera/ui";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, Square, Paperclip, FileText, X, Command, Puzzle, MessageSquarePlus, Brain, Gauge, Settings, Plus, Check, CornerDownLeft, Lightbulb, Target } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelProfile, ModelSelection } from "@modera/contracts";
import { ModelMenu } from "./ModelMenu";
import { ApprovalModeMenu } from "./ApprovalModeMenu";
import { ContextUsage } from "./ContextUsage";
import { PluginComposerActionsSlot } from "../plugin-ui/PluginComposerSlot";
import { AttachmentThumbnail } from "./AttachmentThumbnail";
import { AttachmentImagePreview } from "./AttachmentImagePreview";
import { useComposerCommands } from "./useComposerCommands";
import { ComposerMentions, type MentionNavigation } from "./ComposerMentions";
import { modelAvailable } from "./model-availability";
import { ComposerRunPanel, type RunPanelActivity } from "./ComposerRunPanel";

const clipboardExtension: Readonly<Record<string, string>> = {
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function uploadName(file: File, index: number): string {
  if (file.name.trim()) return file.name;
  const extension = clipboardExtension[file.type] ?? "bin";
  return `clipboard-${new Date().toISOString().replace(/[:.]/g, "-")}-${index + 1}.${extension}`;
}

interface Props {
  readonly onPlugins: () => void;
  readonly onNewConversation: () => void;
  readonly references: readonly import("@modera/contracts").ComposerContextReference[];
  readonly onReferences: (references: readonly import("@modera/contracts").ComposerContextReference[]) => void;
  readonly projectId: string;
  readonly sessionId?: string | undefined;
  readonly inputHistory?: readonly string[];
  readonly attachments?: readonly import("@modera/contracts").Attachment[];
  readonly onAttachments?: (
    files: readonly import("@modera/contracts").Attachment[],
  ) => void;
  readonly onAttachmentError?: (error: string) => void;
  readonly context?: import("@modera/contracts").RunMetrics["context"];
  readonly liveMetrics?: import("@modera/contracts").RunMetrics | undefined;
  readonly runKey?: string | undefined;
  readonly runActivity?: RunPanelActivity;
  readonly runOutcome?: "completed" | "cancelled" | "failed" | undefined;
  readonly compacting?: boolean;
  readonly input: string;
  readonly onInput: (value: string) => void;
  readonly selection: ModelSelection;
  readonly selectionLocked?: boolean;
  readonly onSelection: (value: ModelSelection) => void;
  readonly profiles: readonly ModelProfile[];
  readonly running: boolean;
  readonly waitForCompletion?: boolean;
  readonly pending: boolean;
  readonly onSend: () => void;
  readonly executionMode: NonNullable<import("@modera/contracts").StartRunInput["executionMode"]>;
  readonly onExecutionMode: (mode: NonNullable<import("@modera/contracts").StartRunInput["executionMode"]>) => void;
  readonly advancedModeAvailable: boolean;
  readonly onSteer: () => void;
  readonly onCancel: () => void;
  readonly onSettings: () => void;
}
export function ChatComposer({
  onPlugins,
  onNewConversation,
  references,
  onReferences,
  projectId,
  sessionId,
  inputHistory = [],
  attachments = [],
  onAttachments,
  onAttachmentError,
  context,
  liveMetrics,
  runKey,
  runActivity = "waiting",
  runOutcome,
  compacting = false,
  input,
  onInput,
  selection,
  selectionLocked = false,
  onSelection,
  profiles,
  running,
  waitForCompletion = false,
  pending,
  onSend,
  executionMode,
  onExecutionMode,
  advancedModeAvailable,
  onSteer,
  onCancel,
  onSettings,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const commands = useComposerCommands(projectId, input);
  const [caret, setCaret] = useState(input.length);
  const mentionNavigation = useRef<MentionNavigation>(null);
  const beforeCaret = input.slice(0, caret);
  const mention = /(?:^|\s)@([^\s@]*)$/.exec(beforeCaret);
  const [mentionDismissed, setMentionDismissed] = useState<string | null>(null);
  const mentionOpen = !!mention && mentionDismissed !== input && !pending;
  useEffect(() => { setMentionDismissed(null); }, [input]);
  const query = input.slice(1).split(/\s/)[0]!.toLowerCase();
  const commandArguments = /^\/([^\s]+)\s+(.+)$/.exec(input);
  const candidates = [
    ...(advancedModeAvailable && !running ? [
      { id: "host.plan", title: t("conversation.commandPlan"), description: t("conversation.commandPlanDescription"), aliases: ["plan"] },
      { id: "host.goal", title: t("conversation.commandGoal"), description: t("conversation.commandGoalDescription"), aliases: ["goal"] },
    ] : []),
    { id: "host.plugins", title: t("conversation.commandPlugins"), aliases: ["plugins", "skills"] },
    { id: "host.new", title: t("conversation.new"), aliases: ["new"] },
    ...(!selectionLocked ? [{ id: "host.model", title: t("conversation.commandModel"), aliases: ["model", "reasoning"] }] : []),
    { id: "host.status", title: t("conversation.commandStatus"), aliases: ["status"] },
    { id: "host.attach", title: t("attachments.add"), aliases: ["attach"] },
    { id: "host.settings", title: t("conversation.commandSettings"), aliases: ["settings"] },
    ...(running ? [{ id: "host.stop", title: t("conversation.stop"), aliases: ["stop"] }] : []),
    ...commands.plugins.filter(item => item.kind === "command"),
  ].filter(item => [item.id, item.title, ...(item.aliases ?? [])].some(text => text.toLowerCase().includes(query))).sort((a, b) => {
    const rank = (id: string) => { const index = commands.recent.indexOf(id); return index < 0 ? 100 : index; };
    return rank(a.id) - rank(b.id);
  });
  const [commandBusy, setCommandBusy] = useState(false);
  const [argumentItems, setArgumentItems] = useState<readonly import("@modera/contracts").ComposerCandidate[]>([]);
  const [argumentIndex, setArgumentIndex] = useState(0);
  const argumentCommand = commandArguments ? commands.plugins.find(item => item.kind === "command" && item.aliases?.includes(commandArguments[1]!)) : undefined;
  useEffect(() => {
    if (!argumentCommand || !commandArguments) { setArgumentItems([]); return; }
    let active = true;
    const timer = window.setTimeout(() => {
      void window.modera.composer.call({ projectId, ...(sessionId ? { sessionId } : {}), id: argumentCommand.id, operation: "search", request: { locale: i18n.language, query: commandArguments[2]! } })
        .then(result => { if (active && result && "items" in result) { setArgumentItems(result.items.slice(0, 8)); setArgumentIndex(0); } })
        .catch(() => { if (active) setArgumentItems([]); });
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [projectId, sessionId, argumentCommand?.id, commandArguments?.[2], i18n.language]);
  async function executeCommand(id: string) {
    if (commandBusy || uploading || pending) return;
    if ((id === "host.plan" || id === "host.goal") && (!advancedModeAvailable || running)) return;
    commands.dismiss();
    commands.remember(id);
    if (id === "host.plan" || id === "host.goal") {
      onExecutionMode(id === "host.plan" ? "plan" : "goal");
      onInput(input.replace(/^\/\S+\s*/, ""));
      textarea.current?.focus();
      return;
    }
    if (id === "host.plugins") { onInput(""); onPlugins(); return; }
    if (id === "host.new") { onInput(""); onNewConversation(); return; }
    if (id === "host.model") { onInput(""); textarea.current?.closest(".composer")?.querySelector<HTMLButtonElement>(".model-menu-trigger")?.click(); return; }
    if (id === "host.status") { onInput(""); setPasteNotice(`${selection.model || "—"} · ${selection.reasoningEffort} · ${context ? `${context.inputTokens} / ${context.inputBudget}` : "—"}`); return; }
    if (id === "host.attach") { onInput(""); await attach(); return; }
    if (id === "host.settings") { onInput(""); onSettings(); return; }
    if (id === "host.stop") { onInput(""); onCancel(); return; }
    setCommandBusy(true);
    try {
      const result = await window.modera.composer.call({ projectId, ...(sessionId && !commands.plugins.find(item => item.id === id)?.configurationUiId ? { sessionId } : {}), id, operation: "execute", request: { locale: i18n.language, query: input.replace(/^\/\S+\s*/, "") } });
      if (!Array.isArray(result)) throw new Error(t("conversation.commandResultUnsupported"));
      const nextReferences = [...new Map([...references, ...result.flatMap(edit => edit.type === "context" ? [edit.reference] : [])].map(item => [JSON.stringify([item.providerId, item.resourceId]), item])).values()];
      if (nextReferences.length > 16) throw new Error(t("conversation.contextLimit"));
      const ids = [...new Set(result.flatMap(edit => edit.type === "attach" ? edit.attachmentIds : []))];
      const added = ids.length ? await window.modera.attachments.resolve(ids) : [];
      const merged = [...new Map([...attachments, ...added].map(file => [file.id, file])).values()];
      if (merged.length > 8) throw new Error(t("attachments.limit"));
      if (external && added.some(file => ["image/png", "image/jpeg"].includes(file.mimeType) ? !cliConfig?.cliImages : !cliConfig?.cliFiles || !["application/pdf", "text/plain", "text/markdown", "application/json"].includes(file.mimeType))) throw new Error(t("connections.imagesOnly"));
      if (mounted.current) {
        for (const edit of result) if (edit.type === "configure") window.dispatchEvent(new CustomEvent("modera:composer-configure", { detail: edit.uiId }));
        window.dispatchEvent(new Event("modera:composer-state"));
        onAttachments?.(merged);
        onReferences(nextReferences);
        onInput(result.some(edit => edit.type === "configure") ? input.replace(/^\/\S+\s*/, "") : result.flatMap(edit => edit.type === "insertText" ? [edit.text] : []).join("\n"));
      }
    } catch (cause) { if (mounted.current) onAttachmentError?.(String(cause)); }
    finally { if (mounted.current) setCommandBusy(false); }
  }
  const currentProfile = profiles.find((p) => p.id === selection.profileId);
  const external = currentProfile?.connection?.kind === "agent";
  const cliConfig = currentProfile?.modelConfigurations?.[selection.model];
  const attachmentsDisabled =
    external && !cliConfig?.cliImages && !cliConfig?.cliFiles;
  const mounted = useRef(true);
  const utilityMenu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const closeOutside = (event: Event) => {
      if (utilityMenu.current?.open && !utilityMenu.current.contains(event.target as Node)) utilityMenu.current.open = false;
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("focusin", closeOutside, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("focusin", closeOutside, true);
    };
  }, []);
  const uploadPending = useRef(false);
  const [uploading, setUploading] = useState(false);
  const [previewImage, setPreviewImage] = useState<import("@modera/contracts").Attachment | null>(null);
  const [pasteNotice, setPasteNotice] = useState("");
  const [sendKey, setSendKey] = useState(() => {
    try {
      return localStorage.getItem("modera.composer.sendKey") === "modified"
        ? "modified"
        : "enter";
    } catch {
      return "enter";
    }
  });
  const historyIndex = useRef(-1);
  const historyDraft = useRef("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!pasteNotice) return;
    const timer = window.setTimeout(() => setPasteNotice(""), 3000);
    return () => window.clearTimeout(timer);
  }, [pasteNotice]);
  async function attach(files?: Iterable<File>, pastedText?: string) {
    if (attachmentsDisabled || uploadPending.current || pending || commandBusy) return;
    uploadPending.current = true;
    setUploading(true);
    try {
      const selectedFiles = files ? Array.from(files) : undefined;
      if (
        selectedFiles &&
        (selectedFiles.length + attachments.length > 8 ||
          selectedFiles.some((file) => file.size > 25 * 1024 * 1024))
      )
        throw new Error(t("attachments.limit"));
      const added = selectedFiles
        ? await window.modera.attachments.upload(
            await Promise.all(
              selectedFiles.map(async (file, index) => ({
                name: uploadName(file, index),
                bytes: new Uint8Array(await file.arrayBuffer()),
                ...(index === 0 && pastedText ? { previewText: pastedText.trim().replace(/\s+/g, " ").slice(0, 120) } : {}),
              })),
            ),
          )
        : await window.modera.attachments.pick();
      if (
        external &&
        added.some((file) =>
          ["image/png", "image/jpeg"].includes(file.mimeType)
            ? !cliConfig?.cliImages
            : !cliConfig?.cliFiles ||
              ![
                "application/pdf",
                "text/plain",
                "text/markdown",
                "application/json",
              ].includes(file.mimeType),
        )
      )
        throw new Error(t("connections.imagesOnly"));
      if (added.length + attachments.length > 8)
        throw new Error(t("attachments.limit"));
      if (mounted.current) onAttachments?.([...attachments, ...added]);
      return true;
    } catch (error) {
      if (mounted.current) onAttachmentError?.(String(error));
      return false;
    } finally {
      uploadPending.current = false;
      if (mounted.current) setUploading(false);
    }
  }
  async function attachLargePaste(text: string, start: number, end: number, original: string): Promise<void> {
    const added = await attach([
      new File([text], `pasted-text-${Date.now()}.md`, {
        type: "text/markdown",
      }),
    ], text);
    if (!mounted.current) return;
    if (added) {
      setPasteNotice(t("attachments.largePasteAttached"));
    } else {
      // Never discard clipboard content when the managed attachment cannot be saved.
      onInput(original.slice(0, start) + text + original.slice(end));
    }
  }
  return (
    <ComposerRunPanel key={sessionId ?? projectId} running={running} runKey={runKey} metrics={liveMetrics} activity={runActivity} outcome={runOutcome}>
    <PromptInputSurface
      className="composer"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length) {
          event.preventDefault();
          void attach(event.dataTransfer.files);
        }
      }}
    >
      {!!attachments.length && (
        <div className="attachment-list">
          {attachments.map((file) => {
            const pasted = file.name.startsWith("pasted-text-") && file.mimeType === "text/markdown";
            const image = file.mimeType.startsWith("image/");
            return <span className={`attachment-chip${image ? " attachment-chip-image" : ""}${pasted ? " attachment-chip-pasted-text" : ""}`} key={file.id}>
              {pasted ? <span className="attachment-pasted-icon"><FileText size={20} aria-hidden="true" /></span> : image ? <button type="button" className="attachment-image-open" aria-label={t("attachments.openImage", { name: file.name })} onClick={() => setPreviewImage(file)}><AttachmentThumbnail file={file} /></button> : <FileText size={20} aria-hidden="true" />}
              <span className="attachment-chip-label" >{pasted ? (file.previewText || t("attachments.pastedText")) : file.name}<small>{pasted ? t("attachments.pastedText") : `${Math.ceil(file.size / 1024)} KB`}</small></span>
              <button
                type="button"
                className="attachment-remove"
                aria-label={t("attachments.remove", { name: file.name })}
                disabled={pending || uploading || commandBusy}
                onClick={() =>
                  onAttachments?.(
                    attachments.filter((item) => item.id !== file.id),
                  )
                }
              >
                <X size={13} />
              </button>
            </span>;
          })}
        </div>
      )}
      <AttachmentImagePreview file={previewImage} onClose={() => setPreviewImage(null)} />
      {!!references.length && <div className="attachment-list">{references.map(item => <span className="attachment-chip" key={JSON.stringify([item.providerId, item.resourceId])}>@{item.title}<button type="button" disabled={pending || commandBusy} aria-label={t("attachments.remove", { name: item.title })} onClick={() => onReferences(references.filter(value => value !== item))}><X size={13} /></button></span>)}</div>}
      {pasteNotice && (
        <p className="composer-notice" role="status">
          {pasteNotice}
        </p>
      )}
      <PromptInputTextarea
        disabled={waitForCompletion && pending}
        onSelect={event => setCaret(event.currentTarget.selectionStart)}
        aria-controls={commands.open ? "composer-command-list" : undefined}
        readOnly={uploading || commandBusy}
        ref={textarea}
        value={input}
        aria-label={t("conversation.inputLabel")}
        placeholder={t(
          profiles.length
            ? "conversation.inputPlaceholder"
            : "conversation.noModel",
        )}
        onChange={(event) => {
          setCaret(event.currentTarget.selectionStart);
          historyIndex.current = -1;
          onInput(event.target.value);
        }}
        onPaste={(event) => {
          if (uploading || commandBusy) {
            event.preventDefault();
            return;
          }
          const directFiles = Array.from(event.clipboardData.files);
          const files = directFiles.length
            ? directFiles
            : Array.from(event.clipboardData.items).flatMap((item) => {
                if (item.kind !== "file") return [];
                const file = item.getAsFile();
                return file ? [file] : [];
              });
          if (files.length) {
            event.preventDefault();
            if (attachmentsDisabled) {
              onAttachmentError?.(t("connections.imagesOnly"));
              return;
            }
            void attach(files);
            return;
          }
          const text = event.clipboardData.getData("text/plain");
          if (
            text.length >= 20_000 &&
            !attachmentsDisabled &&
            !pending &&
            !uploading
          ) {
            event.preventDefault();
            void attachLargePaste(text, event.currentTarget.selectionStart, event.currentTarget.selectionEnd, input);
          }
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || uploading || commandBusy) return;
          if (mentionOpen && event.key === "Escape") { event.preventDefault(); setMentionDismissed(input); return; }
          if (mentionOpen && !event.shiftKey && ["ArrowUp", "ArrowDown", "Enter"].includes(event.key)) { event.preventDefault(); mentionNavigation.current?.key(event.key); return; }
          if (commands.open) {
            if (argumentCommand && argumentItems.length && ["ArrowUp", "ArrowDown", "Tab", "Enter"].includes(event.key)) {
              event.preventDefault();
              if (event.key === "ArrowUp" || event.key === "ArrowDown") setArgumentIndex((argumentIndex + (event.key === "ArrowDown" ? 1 : -1) + argumentItems.length) % argumentItems.length);
              else onInput(`/${argumentCommand.aliases?.[0] ?? argumentCommand.id} ${argumentItems[argumentIndex]!.title}`);
              return;
            }
            if (event.key === "Tab" && !event.shiftKey && candidates.length) { event.preventDefault(); const item = candidates[commands.index % candidates.length]!; onInput(`/${item.aliases?.[0] ?? item.id} `); return; }
            if (event.key === "Escape") { event.preventDefault(); commands.dismiss(); return; }
            if (candidates.length && (event.key === "ArrowUp" || event.key === "ArrowDown")) { event.preventDefault(); commands.setIndex((commands.index + (event.key === "ArrowDown" ? 1 : -1) + candidates.length) % candidates.length); return; }
            if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); const item = candidates[commands.index % candidates.length]; if (item) void executeCommand(item.id); return; }
          }
          if (
            event.altKey &&
            (event.key === "ArrowUp" || event.key === "ArrowDown")
          ) {
            event.preventDefault();
            if (!inputHistory.length) return;
            if (historyIndex.current === -1) historyDraft.current = input;
            historyIndex.current = Math.max(
              -1,
              Math.min(
                inputHistory.length - 1,
                historyIndex.current + (event.key === "ArrowUp" ? 1 : -1),
              ),
            );
            onInput(
              historyIndex.current === -1
                ? historyDraft.current
                : inputHistory[historyIndex.current]!,
            );
            return;
          }
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.altKey &&
            (sendKey === "enter" || event.ctrlKey || event.metaKey) &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            if (!uploading) onSend();
          }
        }}
      />
      {mentionOpen && !commandBusy && <ComposerMentions navigation={mentionNavigation} projectId={projectId} sessionId={sessionId} query={mention![1]!} onClose={() => setMentionDismissed(input)} onSelect={reference => {
        const next = [...new Map([...references, reference].map(item => [JSON.stringify([item.providerId, item.resourceId]), item])).values()];
        if (next.length > 16) { onAttachmentError?.(t("conversation.contextLimit")); return; }
        onReferences(next);
        const position = beforeCaret.lastIndexOf("@");
        onInput(input.slice(0, position) + input.slice(caret));
        setCaret(position);
        requestAnimationFrame(() => textarea.current?.setSelectionRange(position, position));
        textarea.current?.focus();
      }} />}
      {commands.open && <div id="composer-command-list" role="listbox" aria-label={t("conversation.commands")}>
        <div className="composer-command-heading">{t("conversation.commands")}</div>
        {candidates.map((item, index) => <div key={item.id} className="composer-command-entry">
          {index === 0 || candidates[index - 1]!.id.startsWith("host.") !== item.id.startsWith("host.") ? <div className="composer-command-group">{item.id.startsWith("host.") ? t("conversation.commandBuiltIn") : t("conversation.commandExtensions")}</div> : null}
          <button type="button" role="option" aria-selected={index === commands.index} disabled={commandBusy} onClick={() => void executeCommand(item.id)}>{item.id === "host.plan" ? <Lightbulb size={16} aria-hidden="true" /> : item.id === "host.goal" ? <Target size={16} aria-hidden="true" /> : item.id === "host.plugins" ? <Puzzle size={16} aria-hidden="true" /> : item.id === "host.new" ? <MessageSquarePlus size={16} aria-hidden="true" /> : item.id === "host.model" ? <Brain size={16} aria-hidden="true" /> : item.id === "host.status" ? <Gauge size={16} aria-hidden="true" /> : item.id === "host.attach" ? <Paperclip size={16} aria-hidden="true" /> : item.id === "host.settings" ? <Settings size={16} aria-hidden="true" /> : <Command size={16} aria-hidden="true" />}<span className="composer-command-copy"><strong>{item.title}</strong><small>{("description" in item ? item.description : undefined) ?? `/${item.aliases?.[0] ?? item.id}`}</small></span><span className="composer-command-alias">/{item.aliases?.[0] ?? item.id}</span></button>
        </div>)}
        {argumentCommand && argumentItems.length > 0 && <div className="composer-command-suggestions"><div className="composer-command-group">{t("conversation.commandSuggestions")}</div>{argumentItems.map((item, index) => <button type="button" key={item.id} role="option" aria-selected={index === argumentIndex} onClick={() => { onInput(`/${argumentCommand.aliases?.[0] ?? argumentCommand.id} ${item.title}`); textarea.current?.focus(); }}><Command size={15} aria-hidden="true" /><span className="composer-command-copy"><strong>{item.title}</strong>{item.description && <small>{item.description}</small>}</span></button>)}</div>}
        {!candidates.length && <span className="composer-command-empty">{t("conversation.noCommands")}</span>}
        <div className="composer-command-footer">↑↓ {t("conversation.commandNavigate")} · Tab {t("conversation.commandComplete")} · Enter {t("conversation.commandRun")}</div>
      </div>}
      <PromptInputToolbar>
        <details ref={utilityMenu} className="composer-utility-menu" onKeyDown={event => { if (event.key === "Escape") { event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); } }}>
          <Tooltip content={t("conversation.composerOptions")}><summary role="button" aria-label={t("conversation.composerOptions")} ><Plus size={18} /></summary></Tooltip>
          <div className="composer-utility-popover">
            <button type="button" disabled={attachmentsDisabled || pending || uploading || commandBusy} onClick={event => { event.currentTarget.closest("details")!.open = false; void attach(); }}>
              <Paperclip size={15} /><span>{t("attachments.add")}</span>
            </button>
            <div className="composer-utility-divider" />
            <span className="composer-utility-heading">{t("conversation.sendKey")}</span>
            {(["enter", "modified"] as const).map(value => <button type="button" key={value} aria-pressed={sendKey === value} onClick={event => {
              setSendKey(value);
              try { localStorage.setItem("modera.composer.sendKey", value); } catch { /* Session preference still applies. */ }
              event.currentTarget.closest("details")!.open = false;
            }}><CornerDownLeft size={15} /><span>{value === "enter" ? "Enter" : "Ctrl/⌘+Enter"}</span>{sendKey === value && <Check size={14} className="composer-utility-check" />}</button>)}
          </div>
        </details>
        <ApprovalModeMenu />
        {executionMode !== "default" && <span className="composer-mode-chip">
          {executionMode === "plan" ? <Lightbulb size={14} aria-hidden="true" /> : <Target size={14} aria-hidden="true" />}
          <span>{t(executionMode === "plan" ? "conversation.modePlan" : "conversation.modeGoal")}</span>
          <button type="button" disabled={running || pending || commandBusy} onClick={() => onExecutionMode("default")} title={t("conversation.removeMode")} aria-label={t("conversation.removeMode")}><X size={13} aria-hidden="true" /></button>
        </span>}
        <PromptInputActions>
          {!waitForCompletion && running && (input.trim() || attachments.length > 0) && (
            !external && <ChatToolbarButton
              type="button"
              disabled={pending || uploading || commandBusy}
              onClick={onSteer}
              title={t("conversation.steerInput")}
              aria-label={t("conversation.steerInput")}
            >{t("conversation.steerInput")}</ChatToolbarButton>
          )}
          {!waitForCompletion && running && (input.trim() || attachments.length > 0) && (
            <ChatToolbarButton
              type="button"
              className="send-button"
              disabled={pending || uploading || commandBusy}
              onClick={onSend}
              title={t("conversation.queueInput")}
              aria-label={t("conversation.queueInput")}
            >
              <ArrowUp size={17} />
            </ChatToolbarButton>
          )}
          <ModelMenu
            profiles={profiles}
            selection={selection}
            disabled={selectionLocked || running || pending || commandBusy}
            onChange={onSelection}
            onSettings={onSettings}
          />
          <ContextUsage context={context} compacting={compacting} />
          <PluginComposerActionsSlot disabled={pending || uploading || commandBusy} />
          <PromptInputSubmit
            className="send-button"
            type="button"
            title={t(running ? "conversation.stop" : executionMode === "plan" ? "conversation.createPlan" : executionMode === "goal" ? "conversation.createGoal" : "conversation.send")}
            aria-label={t(running ? "conversation.stop" : executionMode === "plan" ? "conversation.createPlan" : executionMode === "goal" ? "conversation.createGoal" : "conversation.send")}
            disabled={
              !running &&
              (pending ||
                commandBusy ||
                uploading ||
                (!input.trim() && !attachments.length && !references.length) ||
                !modelAvailable(profiles, selection))
            }
            onClick={running ? onCancel : onSend}
          >
            {running ? <Square size={14} /> : <ArrowUp size={17} />}
          </PromptInputSubmit>
        </PromptInputActions>
      </PromptInputToolbar>
    </PromptInputSurface>
    </ComposerRunPanel>
  );
}
