import { ChatAttachments, ChatToolbarButton, PromptInputSurface, PromptInputTextarea, PromptInputToolbar, PromptInputActions, PromptInputSubmit } from "@modera/ui";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, Square, Pause, Play, Paperclip, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelProfile, ModelSelection } from "@modera/contracts";
import { ModelMenu } from "./ModelMenu";
import { ContextUsage } from "./ContextUsage";
import { AttachmentThumbnail } from "./AttachmentThumbnail";
import { useComposerCommands } from "./useComposerCommands";
import { ComposerMentions, type MentionNavigation } from "./ComposerMentions";
import { modelAvailable } from "./model-availability";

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
  readonly compacting?: boolean;
  readonly pause?: "running" | "requested" | "paused";
  readonly onPause?: () => void;
  readonly input: string;
  readonly onInput: (value: string) => void;
  readonly selection: ModelSelection;
  readonly onSelection: (value: ModelSelection) => void;
  readonly profiles: readonly ModelProfile[];
  readonly running: boolean;
  readonly pending: boolean;
  readonly onSend: () => void;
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
  compacting = false,
  pause = "running",
  onPause,
  input,
  onInput,
  selection,
  onSelection,
  profiles,
  running,
  pending,
  onSend,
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
  const candidates = [
    { id: "host.plugins", title: t("conversation.commandPlugins"), aliases: ["plugins", "skills"] },
    { id: "host.new", title: t("conversation.new"), aliases: ["new"] },
    { id: "host.model", title: t("conversation.commandModel"), aliases: ["model", "reasoning"] },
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
  async function executeCommand(id: string) {
    if (commandBusy || uploading || pending) return;
    commands.dismiss();
    commands.remember(id);
    if (id === "host.plugins") { onInput(""); onPlugins(); return; }
    if (id === "host.new") { onInput(""); onNewConversation(); return; }
    if (id === "host.model") { onInput(""); textarea.current?.closest(".composer")?.querySelector<HTMLButtonElement>(".model-menu-trigger")?.click(); return; }
    if (id === "host.status") { onInput(""); setPasteNotice(`${selection.model || "—"} · ${selection.reasoningEffort} · ${context ? `${context.inputTokens} / ${context.inputBudget}` : "—"}`); return; }
    if (id === "host.attach") { onInput(""); await attach(); return; }
    if (id === "host.settings") { onInput(""); onSettings(); return; }
    if (id === "host.stop") { onInput(""); onCancel(); return; }
    setCommandBusy(true);
    try {
      const result = await window.modera.composer.call({ projectId, ...(sessionId ? { sessionId } : {}), id, operation: "execute", request: { locale: i18n.language, query: input.replace(/^\/\S+\s*/, "") } });
      if (!Array.isArray(result)) throw new Error(t("conversation.commandResultUnsupported"));
      const nextReferences = [...new Map([...references, ...result.flatMap(edit => edit.type === "context" ? [edit.reference] : [])].map(item => [JSON.stringify([item.providerId, item.resourceId]), item])).values()];
      if (nextReferences.length > 16) throw new Error(t("conversation.contextLimit"));
      const ids = [...new Set(result.flatMap(edit => edit.type === "attach" ? edit.attachmentIds : []))];
      const added = ids.length ? await window.modera.attachments.resolve(ids) : [];
      const merged = [...new Map([...attachments, ...added].map(file => [file.id, file])).values()];
      if (merged.length > 8) throw new Error(t("attachments.limit"));
      if (external && added.some(file => ["image/png", "image/jpeg"].includes(file.mimeType) ? !cliConfig?.cliImages : !cliConfig?.cliFiles || !["application/pdf", "text/plain", "text/markdown", "application/json"].includes(file.mimeType))) throw new Error(t("connections.imagesOnly"));
      if (mounted.current) {
        onAttachments?.(merged);
        onReferences(nextReferences);
        onInput(result.flatMap(edit => edit.type === "insertText" ? [edit.text] : []).join("\n"));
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
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const uploadPending = useRef(false);
  const [uploading, setUploading] = useState(false);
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
  const [largePaste, setLargePaste] = useState<{
    text: string;
    start: number;
    end: number;
  } | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!pasteNotice) return;
    const timer = window.setTimeout(() => setPasteNotice(""), 3000);
    return () => window.clearTimeout(timer);
  }, [pasteNotice]);
  async function attach(files?: Iterable<File>) {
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
  async function attachLargePaste(text: string): Promise<void> {
    const added = await attach([
      new File([text], `pasted-text-${Date.now()}.md`, {
        type: "text/markdown",
      }),
    ]);
    if (added && mounted.current) {
      setLargePaste(null);
      setPasteNotice(t("attachments.largePasteAttached"));
    }
  }
  return (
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
          {attachments.map((file) => (
            <span className="attachment-chip" key={file.id}>
              <AttachmentThumbnail file={file} />
              {file.name} · {Math.ceil(file.size / 1024)} KB
              <button
                type="button"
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
            </span>
          ))}
        </div>
      )}
      {!!references.length && <div className="attachment-list">{references.map(item => <span className="attachment-chip" key={JSON.stringify([item.providerId, item.resourceId])}>@{item.title}<button type="button" disabled={pending || commandBusy} aria-label={t("attachments.remove", { name: item.title })} onClick={() => onReferences(references.filter(value => value !== item))}><X size={13} /></button></span>)}</div>}
      {pasteNotice && (
        <p className="composer-notice" role="status">
          {pasteNotice}
        </p>
      )}
      {uploading && <div role="status" className="composer-notice"><progress aria-label={t("attachments.uploading")} /> {t("attachments.uploading")}</div>}
      <PromptInputTextarea
        onSelect={event => setCaret(event.currentTarget.selectionStart)}
        aria-controls={commands.open ? "composer-command-list" : undefined}
        readOnly={!!largePaste || commandBusy}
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
          // A pending review owns its clipboard payload until explicitly resolved.
          if (largePaste || commandBusy) {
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
            setLargePaste({
              text,
              start: event.currentTarget.selectionStart,
              end: event.currentTarget.selectionEnd,
            });
          }
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || largePaste || commandBusy) return;
          if (mentionOpen && event.key === "Escape") { event.preventDefault(); setMentionDismissed(input); return; }
          if (mentionOpen && !event.shiftKey && ["ArrowUp", "ArrowDown", "Enter"].includes(event.key)) { event.preventDefault(); mentionNavigation.current?.key(event.key); return; }
          if (commands.open) {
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
            if (!uploading && !largePaste) onSend();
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
        {candidates.map((item, index) => <button type="button" role="option" aria-selected={index === commands.index} key={item.id} disabled={commandBusy} onClick={() => void executeCommand(item.id)}>{item.title} · /{item.aliases?.[0] ?? item.id}</button>)}
        {!candidates.length && <span>{t("conversation.noCommands")}</span>}
      </div>}
      {largePaste && (
        <div
          className="composer-toolbar"
          role="group"
          aria-label={t("attachments.largePasteChoice")}
        >
          <span>{t("attachments.largePasteChoice")}</span>
          <button
            type="button"
            disabled={uploading || pending}
            onClick={() => void attachLargePaste(largePaste.text)}
          >
            {t("attachments.asFile")}
          </button>
          <button
            type="button"
            disabled={uploading}
            onClick={() => {
              onInput(
                input.slice(0, largePaste.start) +
                  largePaste.text +
                  input.slice(largePaste.end),
              );
              setLargePaste(null);
              textarea.current?.focus();
            }}
          >
            {t("attachments.asText")}
          </button>
          <button
            type="button"
            disabled={uploading}
            onClick={() => setLargePaste(null)}
          >
            {t("attachments.cancelPaste")}
          </button>
        </div>
      )}
      <PromptInputToolbar>
        <PromptInputActions>
          <select
            aria-label={t("conversation.sendKey")}
            title={t("conversation.inputHistoryHint")}
            value={sendKey}
            onChange={(event) => {
              const value = event.target.value;
              setSendKey(value);
              try {
                localStorage.setItem("modera.composer.sendKey", value);
              } catch {
                /* Keep the session preference when storage is unavailable. */
              }
            }}
          >
            <option value="enter">{t("conversation.sendEnter")}</option>
            <option value="modified">{t("conversation.sendModified")}</option>
          </select>
          <ChatToolbarButton
            type="button"
            aria-label={t("attachments.add")}
            title={t("attachments.help")}
            disabled={attachmentsDisabled || pending || uploading || commandBusy}
            onClick={() => void attach()}
          >
            <Paperclip size={16} />
            {uploading ? "…" : null}
          </ChatToolbarButton>
          {running && !external && onPause && (
            <ChatToolbarButton
              type="button"
              className="send-button"
              onClick={onPause}
              title={t(
                pause === "running"
                  ? "conversation.pause"
                  : pause === "requested"
                    ? "conversation.cancelPause"
                    : "conversation.resume",
              )}
              aria-label={t(
                pause === "running"
                  ? "conversation.pause"
                  : pause === "requested"
                    ? "conversation.cancelPause"
                    : "conversation.resume",
              )}
            >
              {pause === "running" ? <Pause size={15} /> : <Play size={15} />}
            </ChatToolbarButton>
          )}
          {running && (input.trim() || attachments.length > 0) && (
            <ChatToolbarButton
              type="button"
              className="send-button"
              disabled={pending || uploading || !!largePaste || commandBusy}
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
            disabled={running || pending || commandBusy}
            onChange={onSelection}
            onSettings={onSettings}
          />
          <ContextUsage context={context} compacting={compacting} />
          <PromptInputSubmit
            className="send-button"
            type="button"
            title={t(running ? "conversation.stop" : "conversation.send")}
            aria-label={t(running ? "conversation.stop" : "conversation.send")}
            disabled={
              !running &&
              (pending ||
                commandBusy ||
                !!largePaste ||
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
  );
}
