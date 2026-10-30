import { useStableEvent } from "./useStableEvent";
import { FileTypeIcon } from "@anypal/ui/files";
import { Tooltip } from "@anypal/ui";
import {
  ChatAttachments,
  ChatToolbarButton,
  PromptInputSurface,
  PromptInputTextarea,
  PromptInputToolbar,
  PromptInputActions,
  PromptInputSubmit,
} from "@anypal/ui";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  LoaderCircle,
  Square,
  Paperclip,
  X,
  Command,
  Brain,
  Gauge,
  Plus,
  Lightbulb,
  Target,
  GitBranch,
} from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import type { ModelProfile, ModelSelection } from "@anypal/contracts";
import { ModelMenu } from "./ModelMenu";
import { ApprovalModeMenu } from "./ApprovalModeMenu";
import { ContextUsage } from "./ContextUsage";
import { contextOccupancy } from "./context-usage";
import { PluginComposerActionsSlot } from "../plugin-ui/PluginComposerSlot";
import type { AudioPreview } from "../plugin-ui/PluginAudioInput";
import { PluginAudioDraft } from "../plugin-ui/PluginAudioDraft";
import { AttachmentThumbnail } from "./AttachmentThumbnail";
import { BrowserAnnotationAttachments } from "./BrowserAnnotationAttachments";
import { AttachmentImagePreview } from "./AttachmentImagePreview";
import { useComposerCommands } from "./useComposerCommands";
import { usePluginComposerModes } from "./usePluginComposerModes";
import { ComposerMentions, type MentionNavigation } from "./ComposerMentions";
import { modelAvailable } from "./model-availability";
import { ComposerRunPanel, type RunPanelActivity } from "./ComposerRunPanel";
import { composerSkillMarker as skillMarker } from "../../app/composer-draft-store";

const clipboardExtension: Readonly<Record<string, string>> = {
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "audio/aac": "aac",
  "audio/flac": "flac",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "weba",
};

function richText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node instanceof HTMLElement && node.dataset.composerSkill)
    return skillMarker;
  if (node.nodeName === "BR") return "\n";
  return (
    [...node.childNodes].map(richText).join("") +
    (node.nodeName === "DIV" ? "\n" : "")
  );
}
const readRichInput = (root: HTMLElement) =>
  [...root.childNodes].map(richText).join("");

function richSelection(root: HTMLElement): { start: number; end: number } {
  const selection = window.getSelection();
  if (
    !selection?.rangeCount ||
    !root.contains(selection.anchorNode) ||
    !root.contains(selection.focusNode)
  )
    return {
      start: readRichInput(root).length,
      end: readRichInput(root).length,
    };
  const range = selection.getRangeAt(0);
  const offset = (node: Node, position: number) => {
    const prefix = document.createRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(node, position);
    return richText(prefix.cloneContents()).length;
  };
  return {
    start: offset(range.startContainer, range.startOffset),
    end: offset(range.endContainer, range.endOffset),
  };
}

function placeRichCaret(root: HTMLElement, position: number): void {
  let remaining = position;
  for (const node of [...root.childNodes]) {
    const length = richText(node).length;
    if (remaining <= length) {
      const range = document.createRange();
      if (node.nodeType === Node.TEXT_NODE) range.setStart(node, remaining);
      else
        range.setStart(
          root,
          [...root.childNodes].indexOf(node) + (remaining ? 1 : 0),
        );
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return;
    }
    remaining -= length;
  }
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
function placeComposerCaret(root: HTMLElement, position: number): void {
  if (root instanceof HTMLTextAreaElement)
    root.setSelectionRange(position, position);
  else placeRichCaret(root, position);
}

function renderRichInput(
  root: HTMLElement,
  value: string,
  skill?: { id: string; name: string },
): void {
  if (
    readRichInput(root) === value &&
    root
      .querySelector("[data-composer-skill]")
      ?.getAttribute("data-composer-skill") === (skill?.id ?? null)
  )
    return;
  const oldCaret = richSelection(root).start;
  root.replaceChildren();
  for (const [index, part] of value.split(skillMarker).entries()) {
    if (index) {
      const token = document.createElement("span");
      token.className = "composer-inline-skill";
      token.contentEditable = "false";
      token.dataset.composerSkill = skill?.id ?? "";
      token.textContent = skill?.name ?? "";
      root.append(token);
    }
    if (part) root.append(document.createTextNode(part));
  }
  if (document.activeElement === root)
    placeRichCaret(root, Math.min(oldCaret, value.length));
}

function uploadName(file: File, index: number): string {
  if (file.name.trim()) return file.name;
  const extension = clipboardExtension[file.type] ?? "bin";
  return `clipboard-${new Date().toISOString().replace(/[:.]/g, "-")}-${index + 1}.${extension}`;
}

interface Props {
  readonly showMetrics?: boolean;
  readonly skill?:
    | import("../../app/composer-draft-store").ComposerSkill
    | undefined;
  readonly onSkill: (
    skill: import("../../app/composer-draft-store").ComposerSkill | undefined,
  ) => void;
  readonly references: readonly import("@anypal/contracts").ComposerContextReference[];
  readonly onReferences: (
    references: readonly import("@anypal/contracts").ComposerContextReference[],
  ) => void;
  readonly projectId: string;
  readonly sessionId?: string | undefined;
  readonly autoFocus?: boolean;
  readonly focusRequest?: number;
  readonly inputHistory?: readonly string[];
  readonly attachments?: readonly import("@anypal/contracts").Attachment[];
  readonly onAttachments?: (
    files: readonly import("@anypal/contracts").Attachment[],
  ) => void;
  readonly onAttachmentError?: (error: string) => void;
  readonly context?: import("@anypal/contracts").RunMetrics["context"];
  readonly liveStartedAt?: number | undefined;
  readonly liveMetrics?: import("@anypal/contracts").RunMetrics | undefined;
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
  readonly onCommandMessage?: (sessionId: string) => void | Promise<void>;
  readonly executionMode: NonNullable<
    import("@anypal/contracts").StartRunInput["executionMode"]
  >;
  readonly onExecutionMode: (
    mode: NonNullable<
      import("@anypal/contracts").StartRunInput["executionMode"]
    >,
  ) => void;
  readonly advancedModeAvailable: boolean;
  readonly onSteer: () => void;
  readonly onCancel: () => void;
  readonly onSettings: () => void;
}
export function ChatComposer({
  showMetrics = true,
  skill,
  onSkill,
  references,
  onReferences,
  projectId,
  sessionId,
  autoFocus = false,
  focusRequest = 0,
  inputHistory = [],
  attachments = [],
  onAttachments,
  onAttachmentError,
  context,
  liveMetrics,
  liveStartedAt,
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
  onCommandMessage,
  executionMode,
  onExecutionMode,
  advancedModeAvailable,
  onSteer,
  onCancel,
  onSettings,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const [caret, setCaret] = useState(input.length);
  const beforeCaret = input.slice(0, caret);
  const slashMatch = /(?:^|\s)\/([^\s/]*)$/.exec(beforeCaret);
  const slashIndex = slashMatch ? beforeCaret.lastIndexOf("/") : -1;
  const commands = useComposerCommands(
    projectId,
    input,
    slashMatch?.[1] ?? null,
  );
  const pluginModes = usePluginComposerModes();
  const activePluginMode = pluginModes.modes.find((mode) => mode.enabled);
  const changePluginMode = async (id: string, enabled: boolean) => {
    try {
      if (enabled) {
        for (const mode of pluginModes.modes)
          if (mode.enabled && mode.id !== id)
            await pluginModes.setMode(mode.id, false);
        onExecutionMode("default");
      }
      await pluginModes.setMode(id, enabled);
    } catch {
      onAttachmentError?.(
        i18n.language.startsWith("zh")
          ? "无法切换输入模式，请重试。"
          : "Couldn't switch the input mode. Try again.",
      );
    }
  };
  const changeExecutionMode = async (mode: "default" | "plan" | "goal") => {
    if (mode !== "default")
      for (const item of pluginModes.modes)
        if (item.enabled) await changePluginMode(item.id, false);
    onExecutionMode(mode);
  };
  const mentionNavigation = useRef<MentionNavigation>(null);
  const mention = /(?:^|\s)@([^\s@]*)$/.exec(beforeCaret);
  const [mentionDismissed, setMentionDismissed] = useState<string | null>(null);
  const mentionOpen = !!mention && mentionDismissed !== input && !pending;
  useEffect(() => {
    setMentionDismissed(null);
  }, [input]);
  const query = (slashMatch?.[1] ?? "").toLowerCase();
  const commandArguments = /^\/([^\s]+)\s+(.+)$/.exec(input);
  const candidates = [
    ...commands.skills.map((skill) => ({
      id: `skill:${skill.id}`,
      title: skill.name,
      description: skill.description,
      aliases: [skill.name],
      skill,
    })),
    ...(advancedModeAvailable && !running
      ? [
          {
            id: "host.plan",
            title: t("conversation.commandPlan"),
            description: t("conversation.commandPlanDescription"),
            aliases: ["plan"],
          },
          {
            id: "host.goal",
            title: t("conversation.commandGoal"),
            description: t("conversation.commandGoalDescription"),
            aliases: ["goal"],
          },
        ]
      : []),
    ...(!running
      ? pluginModes.modes.map((mode) => ({
          id: `plugin-mode:${mode.id}`,
          title: mode.title,
          description: mode.description,
          aliases: [mode.alias],
        }))
      : []),
    ...(!selectionLocked
      ? [
          {
            id: "host.model",
            title: t("conversation.commandModel"),
            aliases: ["model", "reasoning"],
          },
        ]
      : []),
    {
      id: "host.status",
      title: t("conversation.commandStatus"),
      aliases: ["status"],
    },
    { id: "host.attach", title: t("attachments.add"), aliases: ["attach"] },
    ...(running
      ? [{ id: "host.stop", title: t("conversation.stop"), aliases: ["stop"] }]
      : []),
    ...commands.plugins.filter((item) => item.kind === "command"),
  ]
    .filter((item) =>
      [item.id, item.title, ...(item.aliases ?? [])].some((text) =>
        text.toLowerCase().includes(query),
      ),
    )
    .sort((a, b) => {
      const rank = (id: string) => {
        const index = commands.recent.indexOf(id);
        return index < 0 ? 100 : index;
      };
      return rank(a.id) - rank(b.id);
    });
  const [commandBusy, setCommandBusy] = useState(false);
  const [voice, setVoice] = useState<AudioPreview | null>(null);
  const voiceInput = useRef({ input, onInput });
  voiceInput.current = { input, onInput };
  useEffect(() => {
    setVoice(null);
  }, [projectId, sessionId]);
  const [argumentItems, setArgumentItems] = useState<
    readonly import("@anypal/contracts").ComposerCandidate[]
  >([]);
  const [argumentIndex, setArgumentIndex] = useState(0);
  const argumentCommand = commandArguments
    ? commands.plugins.find(
        (item) =>
          item.kind === "command" &&
          item.aliases?.includes(commandArguments[1]!),
      )
    : undefined;
  useEffect(() => {
    if (!argumentCommand || !commandArguments) {
      setArgumentItems([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void window.pal.composer
        .call({
          projectId,
          ...(sessionId ? { sessionId } : {}),
          id: argumentCommand.id,
          operation: "search",
          request: { locale: i18n.language, query: commandArguments[2]! },
        })
        .then((result) => {
          if (active && result && "items" in result) {
            setArgumentItems(result.items.slice(0, 8));
            setArgumentIndex(0);
          }
        })
        .catch(() => {
          if (active) setArgumentItems([]);
        });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    projectId,
    sessionId,
    argumentCommand?.id,
    commandArguments?.[2],
    i18n.language,
  ]);
  async function executeCommand(id: string) {
    if (commandBusy || uploading || pending) return;
    if (
      (id === "host.plan" || id === "host.goal") &&
      (!advancedModeAvailable || running)
    )
      return;
    commands.dismiss();
    commands.remember(id);
    if (id.startsWith("skill:")) {
      const selected = commands.skills.find((item) => item.id === id.slice(6));
      if (!selected) return;
      const prefix = input
        .slice(0, slashIndex < 0 ? 0 : slashIndex)
        .replace(skillMarker, "");
      const suffix = input.slice(caret).replace(skillMarker, "");
      const next = prefix + skillMarker + suffix;
      onSkill({ id: selected.id, name: selected.name });
      onInput(next);
      setCaret(prefix.length + 1);
      textarea.current?.focus();
      requestAnimationFrame(() => {
        if (textarea.current)
          placeComposerCaret(textarea.current, prefix.length + 1);
      });
      return;
    }
    if (id === "host.plan" || id === "host.goal") {
      await changeExecutionMode(id === "host.plan" ? "plan" : "goal");
      onInput(input.replace(/^\/\S+\s*/, ""));
      textarea.current?.focus();
      return;
    }
    if (id.startsWith("plugin-mode:")) {
      const mode = pluginModes.modes.find(
        (item) => item.id === id.slice("plugin-mode:".length),
      );
      if (!mode) return;
      await changePluginMode(mode.id, !mode.enabled);
      onInput(input.replace(/^\/\S+\s*/, ""));
      textarea.current?.focus();
      return;
    }
    if (id === "host.model") {
      onInput("");
      textarea.current
        ?.closest(".composer")
        ?.querySelector<HTMLButtonElement>(".model-menu-trigger")
        ?.click();
      return;
    }
    if (id === "host.status") {
      onInput("");
      setPasteNotice(
        `${selection.model || "—"} · ${selection.reasoningEffort} · ${context ? `${contextOccupancy(context).total} / ${context.inputBudget}` : "—"}`,
      );
      return;
    }
    if (id === "host.attach") {
      onInput("");
      await attach();
      return;
    }
    if (id === "host.stop") {
      onInput("");
      onCancel();
      return;
    }
    setCommandBusy(true);
    try {
      const configurationCommand = commands.plugins.find(
        (item) => item.id === id,
      )?.configurationUiId;
      let commandSessionId = sessionId;
      if (!commandSessionId && !configurationCommand) {
        const draft = await window.pal.conversations.create(projectId);
        if (!draft.ok)
          throw new Error("Unable to create a conversation for this command");
        commandSessionId = draft.value.id;
      }
      const result = await window.pal.composer.call({
        projectId,
        ...(commandSessionId && !configurationCommand
          ? { sessionId: commandSessionId }
          : {}),
        id,
        operation: "execute",
        request: {
          locale: i18n.language,
          query: input.replace(/^\/\S+\s*/, ""),
        },
      });
      if (!Array.isArray(result))
        throw new Error(t("conversation.commandResultUnsupported"));
      if (
        commandSessionId &&
        result.some((edit) => edit.type === "appendMessage")
      )
        await onCommandMessage?.(commandSessionId);
      const nextReferences = [
        ...new Map(
          [
            ...references,
            ...result.flatMap((edit) =>
              edit.type === "context" ? [edit.reference] : [],
            ),
          ].map((item) => [
            JSON.stringify([item.providerId, item.resourceId]),
            item,
          ]),
        ).values(),
      ];
      if (nextReferences.length > 16)
        throw new Error(t("conversation.contextLimit"));
      const ids = [
        ...new Set(
          result.flatMap((edit) =>
            edit.type === "attach" ? edit.attachmentIds : [],
          ),
        ),
      ];
      const added = ids.length ? await window.pal.attachments.resolve(ids) : [];
      const merged = [
        ...new Map(
          [...attachments, ...added].map((file) => [file.id, file]),
        ).values(),
      ];
      if (merged.length > 8) throw new Error(t("attachments.limit"));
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
      if (mounted.current) {
        for (const edit of result)
          if (edit.type === "configure")
            window.dispatchEvent(
              new CustomEvent("pal.composer-configure", {
                detail: edit.uiId,
              }),
            );
        window.dispatchEvent(new Event("pal.composer-state"));
        onAttachments?.(merged);
        onReferences(nextReferences);
        onInput(
          result.some((edit) => edit.type === "configure")
            ? input.replace(/^\/\S+\s*/, "")
            : result
                .flatMap((edit) =>
                  edit.type === "insertText" ? [edit.text] : [],
                )
                .join("\n"),
        );
      }
    } catch (cause) {
      if (mounted.current) onAttachmentError?.(String(cause));
    } finally {
      if (mounted.current) setCommandBusy(false);
    }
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
      if (
        utilityMenu.current?.open &&
        !utilityMenu.current.contains(event.target as Node)
      )
        utilityMenu.current.open = false;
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
  const [previewImage, setPreviewImage] = useState<
    import("@anypal/contracts").Attachment | null
  >(null);
  const [pasteNotice, setPasteNotice] = useState("");
  const historyIndex = useRef(-1);
  const historyDraft = useRef("");
  const textarea = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => {
      textarea.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocus, focusRequest]);
  useEffect(() => {
    if (textarea.current instanceof HTMLDivElement)
      renderRichInput(textarea.current, input, skill);
  }, [input, skill?.id, skill?.name]);
  useEffect(() => {
    if (!pasteNotice) return;
    const timer = window.setTimeout(() => setPasteNotice(""), 3000);
    return () => window.clearTimeout(timer);
  }, [pasteNotice]);
  function acceptAttachments(
    added: readonly import("@anypal/contracts").Attachment[],
  ) {
    if (attachmentsDisabled) throw new Error(t("connections.imagesOnly"));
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
  }
  const fileSources = useRef(new Map<string, string>());
  const receiveFileAttachment = useStableEvent(
    (value: {
      projectId: string;
      sessionId?: string;
      sourcePath: string;
      attachment: import("@anypal/contracts").Attachment;
    }) => {
      if (
        value.projectId !== projectId ||
        (value.sessionId && value.sessionId !== sessionId)
      )
        return;
      try {
        const previous = fileSources.current.get(value.sourcePath);
        if (previous && attachments.some((file) => file.id === previous))
          return;
        acceptAttachments([value.attachment]);
        fileSources.current.set(value.sourcePath, value.attachment.id);
        textarea.current?.focus({ preventScroll: true });
      } catch (cause) {
        onAttachmentError?.(String(cause));
      }
    },
  );
  useEffect(
    () => window.pal.composer.onFileAttachment(receiveFileAttachment),
    [receiveFileAttachment],
  );
  async function attach(files?: Iterable<File>, pastedText?: string) {
    if (attachmentsDisabled || uploadPending.current || pending || commandBusy)
      return;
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
        ? await window.pal.attachments.upload(
            await Promise.all(
              selectedFiles.map(async (file, index) => ({
                name: uploadName(file, index),
                bytes: new Uint8Array(await file.arrayBuffer()),
                ...(file.type ? { mimeType: file.type } : {}),
                ...(index === 0 && pastedText
                  ? {
                      previewText: pastedText
                        .trim()
                        .replace(/\s+/g, " ")
                        .slice(0, 120),
                    }
                  : {}),
              })),
            ),
          )
        : await window.pal.attachments.pick();
      acceptAttachments(added);
      return true;
    } catch (error) {
      if (mounted.current) onAttachmentError?.(String(error));
      return false;
    } finally {
      uploadPending.current = false;
      if (mounted.current) setUploading(false);
    }
  }
  async function attachLargePaste(
    text: string,
    start: number,
    end: number,
    original: string,
  ): Promise<void> {
    const added = await attach(
      [
        new File([text], `pasted-text-${Date.now()}.md`, {
          type: "text/markdown",
        }),
      ],
      text,
    );
    if (!mounted.current) return;
    if (added) {
      setPasteNotice(t("attachments.largePasteAttached"));
    } else {
      // Never discard clipboard content when the managed attachment cannot be saved.
      onInput(original.slice(0, start) + text + original.slice(end));
    }
  }
  return (
    <ComposerRunPanel
      enabled={showMetrics}
      key={sessionId ?? projectId}
      running={running}
      runKey={runKey}
      metrics={liveMetrics}
      startedAt={liveStartedAt}
      activity={runActivity}
      outcome={runOutcome}
    >
      <PromptInputSurface
        className="composer"
        data-voice-active={voice ? "true" : undefined}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files"))
            event.preventDefault();
        }}
        onDrop={(event) => {
          if (event.dataTransfer.files.length) {
            event.preventDefault();
            void attach(event.dataTransfer.files);
          }
        }}
      >
        <BrowserAnnotationAttachments
          files={attachments}
          projectId={projectId}
          sessionId={sessionId}
          disabled={pending || uploading || commandBusy}
          zh={i18n.language.startsWith("zh")}
          onError={onAttachmentError}
        />
        {attachments.some((file) => !file.browserAnnotation) && (
          <div className="attachment-list">
            {attachments
              .filter((file) => !file.browserAnnotation)
              .map((file) => {
                const pasted =
                  file.name.startsWith("pasted-text-") &&
                  file.mimeType === "text/markdown";
                const image = file.mimeType.startsWith("image/");
                return (
                  <span
                    className={`attachment-chip${image ? " attachment-chip-image" : ""}${pasted ? " attachment-chip-pasted-text" : ""}`}
                    key={file.id}
                  >
                    {pasted ? (
                      <span className="attachment-pasted-icon">
                        <FileTypeIcon path={file.name} />
                      </span>
                    ) : image ? (
                      <button
                        type="button"
                        className="attachment-image-open"
                        aria-label={t("attachments.openImage", {
                          name: file.name,
                        })}
                        onClick={() => setPreviewImage(file)}
                      >
                        <AttachmentThumbnail file={file} />
                      </button>
                    ) : (
                      <FileTypeIcon path={file.name} />
                    )}
                    <span className="attachment-chip-label">
                      {pasted
                        ? file.previewText || t("attachments.pastedText")
                        : file.name}
                      <small>
                        {pasted
                          ? t("attachments.pastedText")
                          : `${Math.ceil(file.size / 1024)} KB`}
                      </small>
                    </span>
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
                  </span>
                );
              })}
          </div>
        )}
        <AttachmentImagePreview
          file={previewImage}
          onClose={() => setPreviewImage(null)}
        />
        {!!references.length && (
          <div className="attachment-list">
            {references.map((item) => (
              <span
                className="attachment-chip"
                key={JSON.stringify([item.providerId, item.resourceId])}
              >
                @{item.title}
                <button
                  type="button"
                  disabled={pending || commandBusy}
                  aria-label={t("attachments.remove", { name: item.title })}
                  onClick={() =>
                    onReferences(references.filter((value) => value !== item))
                  }
                >
                  <X size={13} />
                </button>
              </span>
            ))}
          </div>
        )}
        {pasteNotice && (
          <p className="composer-notice" role="status">
            {pasteNotice}
          </p>
        )}
        {!skill && (
          <PromptInputTextarea
            disabled={waitForCompletion && pending}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            aria-controls={commands.open ? "composer-command-list" : undefined}
            readOnly={uploading || commandBusy}
            ref={(element) => {
              textarea.current = element;
            }}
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
                if (attachmentsDisabled)
                  onAttachmentError?.(t("connections.imagesOnly"));
                else void attach(files);
                return;
              }
              const text = event.clipboardData.getData("text/plain");
              if (text.length >= 20_000 && !attachmentsDisabled && !pending) {
                event.preventDefault();
                void attachLargePaste(
                  text,
                  event.currentTarget.selectionStart,
                  event.currentTarget.selectionEnd,
                  input,
                );
              }
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || uploading || commandBusy)
                return;
              if (mentionOpen && event.key === "Escape") {
                event.preventDefault();
                setMentionDismissed(input);
                return;
              }
              if (
                mentionOpen &&
                !event.shiftKey &&
                ["ArrowUp", "ArrowDown", "Enter"].includes(event.key)
              ) {
                event.preventDefault();
                mentionNavigation.current?.key(event.key);
                return;
              }
              if (argumentCommand && event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void executeCommand(argumentCommand.id);
                return;
              }
              if (commands.open) {
                if (
                  argumentCommand &&
                  argumentItems.length &&
                  ["ArrowUp", "ArrowDown", "Tab", "Enter"].includes(event.key)
                ) {
                  event.preventDefault();
                  if (event.key === "ArrowUp" || event.key === "ArrowDown")
                    setArgumentIndex(
                      (argumentIndex +
                        (event.key === "ArrowDown" ? 1 : -1) +
                        argumentItems.length) %
                        argumentItems.length,
                    );
                  else
                    onInput(
                      `/${argumentCommand.aliases?.[0] ?? argumentCommand.id} ${argumentItems[argumentIndex]!.title}`,
                    );
                  return;
                }
                if (
                  event.key === "Tab" &&
                  !event.shiftKey &&
                  candidates.length
                ) {
                  event.preventDefault();
                  const item = candidates[commands.index % candidates.length]!;
                  onInput(`/${item.aliases?.[0] ?? item.id} `);
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  commands.dismiss();
                  return;
                }
                if (
                  candidates.length &&
                  (event.key === "ArrowUp" || event.key === "ArrowDown")
                ) {
                  event.preventDefault();
                  commands.setIndex(
                    (commands.index +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      candidates.length) %
                      candidates.length,
                  );
                  return;
                }
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  const item = candidates[commands.index % candidates.length];
                  if (item) void executeCommand(item.id);
                  return;
                }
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
                !event.ctrlKey &&
                !event.metaKey
              ) {
                event.preventDefault();
                if (!voice) onSend();
              } else if (
                event.key === "Enter" &&
                (event.ctrlKey || event.metaKey)
              ) {
                event.preventDefault();
                const { selectionStart, selectionEnd } = event.currentTarget;
                onInput(
                  input.slice(0, selectionStart) +
                    "\n" +
                    input.slice(selectionEnd),
                );
                setCaret(selectionStart + 1);
                requestAnimationFrame(() => {
                  if (textarea.current)
                    placeComposerCaret(textarea.current, selectionStart + 1);
                });
              }
            }}
          />
        )}
        {skill && (
          <div
            className="composer-rich-input"
            role="textbox"
            aria-multiline="true"
            contentEditable={
              !((waitForCompletion && pending) || uploading || commandBusy)
            }
            suppressContentEditableWarning
            onKeyUp={(event) =>
              setCaret(richSelection(event.currentTarget).start)
            }
            onMouseUp={(event) =>
              setCaret(richSelection(event.currentTarget).start)
            }
            onDrop={(event) => {
              if (event.dataTransfer.files.length) return;
              const text = event.dataTransfer.getData("text/plain");
              if (!text) return;
              event.preventDefault();
              const selection = richSelection(event.currentTarget);
              onInput(
                input.slice(0, selection.start) +
                  text +
                  input.slice(selection.end),
              );
              requestAnimationFrame(() => {
                if (textarea.current)
                  placeComposerCaret(
                    textarea.current,
                    selection.start + text.length,
                  );
              });
            }}
            aria-controls={commands.open ? "composer-command-list" : undefined}
            ref={(element) => {
              textarea.current = element;
            }}
            aria-label={t("conversation.inputLabel")}
            data-placeholder={
              skill
                ? ""
                : t(
                    profiles.length
                      ? "conversation.inputPlaceholder"
                      : "conversation.noModel",
                  )
            }
            onInput={(event) => {
              const next = readRichInput(event.currentTarget);
              setCaret(richSelection(event.currentTarget).start);
              historyIndex.current = -1;
              if (!next.includes(skillMarker) && skill) onSkill(undefined);
              onInput(next);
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
              const selection = richSelection(event.currentTarget);
              if (
                text.length >= 20_000 &&
                !attachmentsDisabled &&
                !pending &&
                !uploading
              ) {
                event.preventDefault();
                void attachLargePaste(
                  text,
                  selection.start,
                  selection.end,
                  input,
                );
              } else if (text) {
                event.preventDefault();
                onInput(
                  input.slice(0, selection.start) +
                    text +
                    input.slice(selection.end),
                );
                setCaret(selection.start + text.length);
                requestAnimationFrame(() => {
                  if (textarea.current)
                    placeComposerCaret(
                      textarea.current,
                      selection.start + text.length,
                    );
                });
              }
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || uploading || commandBusy)
                return;
              if (event.key === "Enter" && event.shiftKey) {
                event.preventDefault();
                const selection = richSelection(event.currentTarget);
                onInput(
                  input.slice(0, selection.start) +
                    "\n" +
                    input.slice(selection.end),
                );
                setCaret(selection.start + 1);
                requestAnimationFrame(() => {
                  if (textarea.current)
                    placeComposerCaret(textarea.current, selection.start + 1);
                });
                return;
              }
              if (mentionOpen && event.key === "Escape") {
                event.preventDefault();
                setMentionDismissed(input);
                return;
              }
              if (
                mentionOpen &&
                !event.shiftKey &&
                ["ArrowUp", "ArrowDown", "Enter"].includes(event.key)
              ) {
                event.preventDefault();
                mentionNavigation.current?.key(event.key);
                return;
              }
              if (argumentCommand && event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void executeCommand(argumentCommand.id);
                return;
              }
              if (commands.open) {
                if (
                  argumentCommand &&
                  argumentItems.length &&
                  ["ArrowUp", "ArrowDown", "Tab", "Enter"].includes(event.key)
                ) {
                  event.preventDefault();
                  if (event.key === "ArrowUp" || event.key === "ArrowDown")
                    setArgumentIndex(
                      (argumentIndex +
                        (event.key === "ArrowDown" ? 1 : -1) +
                        argumentItems.length) %
                        argumentItems.length,
                    );
                  else
                    onInput(
                      `/${argumentCommand.aliases?.[0] ?? argumentCommand.id} ${argumentItems[argumentIndex]!.title}`,
                    );
                  return;
                }
                if (
                  event.key === "Tab" &&
                  !event.shiftKey &&
                  candidates.length
                ) {
                  event.preventDefault();
                  const item = candidates[commands.index % candidates.length]!;
                  onInput(`/${item.aliases?.[0] ?? item.id} `);
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  commands.dismiss();
                  return;
                }
                if (
                  candidates.length &&
                  (event.key === "ArrowUp" || event.key === "ArrowDown")
                ) {
                  event.preventDefault();
                  commands.setIndex(
                    (commands.index +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      candidates.length) %
                      candidates.length,
                  );
                  return;
                }
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  const item = candidates[commands.index % candidates.length];
                  if (item) void executeCommand(item.id);
                  return;
                }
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
                !event.ctrlKey &&
                !event.metaKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                if (!uploading && !voice) onSend();
              } else if (event.key === "Enter") {
                event.preventDefault();
                const selection = richSelection(event.currentTarget);
                onInput(
                  input.slice(0, selection.start) +
                    "\n" +
                    input.slice(selection.end),
                );
                setCaret(selection.start + 1);
                requestAnimationFrame(() => {
                  if (textarea.current)
                    placeComposerCaret(textarea.current, selection.start + 1);
                });
              }
            }}
          />
        )}
        {mentionOpen && !commandBusy && (
          <ComposerMentions
            navigation={mentionNavigation}
            projectId={projectId}
            sessionId={sessionId}
            query={mention![1]!}
            onClose={() => setMentionDismissed(input)}
            onSelect={(reference) => {
              const next = [
                ...new Map(
                  [...references, reference].map((item) => [
                    JSON.stringify([item.providerId, item.resourceId]),
                    item,
                  ]),
                ).values(),
              ];
              if (next.length > 16) {
                onAttachmentError?.(t("conversation.contextLimit"));
                return;
              }
              onReferences(next);
              const position = beforeCaret.lastIndexOf("@");
              onInput(input.slice(0, position) + input.slice(caret));
              setCaret(position);
              requestAnimationFrame(() => {
                if (textarea.current)
                  placeComposerCaret(textarea.current, position);
              });
              textarea.current?.focus();
            }}
          />
        )}
        {commands.open && (
          <div
            id="composer-command-list"
            role="listbox"
            aria-label={t("conversation.commands")}
          >
            <div className="composer-command-heading">
              {t("conversation.commands")}
            </div>
            {candidates.map((item, index) => (
              <div key={item.id} className="composer-command-entry">
                {index === 0 ||
                (candidates[index - 1]!.id.startsWith("skill:")
                  ? "skill"
                  : candidates[index - 1]!.id.startsWith("host.")
                    ? "host"
                    : "extension") !==
                  (item.id.startsWith("skill:")
                    ? "skill"
                    : item.id.startsWith("host.")
                      ? "host"
                      : "extension") ? (
                  <div className="composer-command-group">
                    {item.id.startsWith("skill:")
                      ? i18n.language.startsWith("zh")
                        ? "技能"
                        : "Skills"
                      : item.id.startsWith("host.")
                        ? t("conversation.commandBuiltIn")
                        : t("conversation.commandExtensions")}
                  </div>
                ) : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === commands.index}
                  disabled={commandBusy}
                  onClick={() => void executeCommand(item.id)}
                >
                  {item.id === "host.plan" ? (
                    <Lightbulb size={16} aria-hidden="true" />
                  ) : item.id === "host.goal" ? (
                    <Target size={16} aria-hidden="true" />
                  ) : item.id === "host.model" ? (
                    <Brain size={16} aria-hidden="true" />
                  ) : item.id === "host.status" ? (
                    <Gauge size={16} aria-hidden="true" />
                  ) : item.id === "host.attach" ? (
                    <Paperclip size={16} aria-hidden="true" />
                  ) : (
                    <Command size={16} aria-hidden="true" />
                  )}
                  <span className="composer-command-copy">
                    <strong>{item.title}</strong>
                    <small>
                      {("description" in item ? item.description : undefined) ??
                        `/${item.aliases?.[0] ?? item.id}`}
                    </small>
                  </span>
                  <span className="composer-command-alias">
                    {item.id.startsWith("skill:")
                      ? commands.skills.find(
                          (skill) => `skill:${skill.id}` === item.id,
                        )?.origin === "bundled"
                        ? i18n.language.startsWith("zh")
                          ? "内置"
                          : "Built-in"
                        : i18n.language.startsWith("zh")
                          ? "个人"
                          : "Personal"
                      : `/${item.aliases?.[0] ?? item.id}`}
                  </span>
                </button>
              </div>
            ))}
            {argumentCommand && argumentItems.length > 0 && (
              <div className="composer-command-suggestions">
                <div className="composer-command-group">
                  {t("conversation.commandSuggestions")}
                </div>
                {argumentItems.map((item, index) => (
                  <button
                    type="button"
                    key={item.id}
                    role="option"
                    aria-selected={index === argumentIndex}
                    onClick={() => {
                      onInput(
                        `/${argumentCommand.aliases?.[0] ?? argumentCommand.id} ${item.title}`,
                      );
                      textarea.current?.focus();
                    }}
                  >
                    <Command size={15} aria-hidden="true" />
                    <span className="composer-command-copy">
                      <strong>{item.title}</strong>
                      {item.description && <small>{item.description}</small>}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {!candidates.length && (
              <span className="composer-command-empty">
                {t("conversation.noCommands")}
              </span>
            )}
            <div className="composer-command-footer">
              ↑↓ {t("conversation.commandNavigate")} · Tab{" "}
              {t("conversation.commandComplete")} · Enter{" "}
              {t("conversation.commandRun")}
            </div>
          </div>
        )}
        <PluginAudioDraft voice={voice} zh={i18n.language.startsWith("zh")} />
        <PromptInputToolbar>
          <details
            ref={utilityMenu}
            className="composer-utility-menu"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }
            }}
          >
            <Tooltip content={t("conversation.composerOptions")}>
              <summary
                role="button"
                aria-label={t("conversation.composerOptions")}
              >
                <Plus size={18} />
              </summary>
            </Tooltip>
            <div className="composer-utility-popover">
              <button
                type="button"
                disabled={
                  attachmentsDisabled || pending || uploading || commandBusy
                }
                onClick={(event) => {
                  event.currentTarget.closest("details")!.open = false;
                  void attach();
                }}
              >
                <Paperclip size={15} />
                <span>{t("attachments.add")}</span>
              </button>
              {pluginModes.modes.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  aria-pressed={mode.enabled}
                  disabled={running || pending || pluginModes.busy}
                  onClick={(event) => {
                    event.currentTarget.closest("details")!.open = false;
                    void changePluginMode(mode.id, !mode.enabled);
                  }}
                >
                  <GitBranch size={15} aria-hidden="true" />
                  <span>
                    {mode.title}
                    {mode.enabled ? " ✓" : ""}
                  </span>
                </button>
              ))}
            </div>
          </details>
          <ApprovalModeMenu />
          {executionMode !== "default" && (
            <span className="composer-mode-chip">
              {executionMode === "plan" ? (
                <Lightbulb size={14} aria-hidden="true" />
              ) : (
                <Target size={14} aria-hidden="true" />
              )}
              <span>
                {t(
                  executionMode === "plan"
                    ? "conversation.modePlan"
                    : "conversation.modeGoal",
                )}
              </span>
              <button
                type="button"
                disabled={running || pending || commandBusy}
                onClick={() => void changeExecutionMode("default")}
                title={t("conversation.removeMode")}
                aria-label={t("conversation.removeMode")}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </span>
          )}
          {activePluginMode && (
            <span className="composer-mode-chip">
              <GitBranch size={14} aria-hidden="true" />
              <span>{activePluginMode.title}</span>
              <button
                type="button"
                disabled={running || pending || pluginModes.busy}
                onClick={() =>
                  void changePluginMode(activePluginMode.id, false)
                }
                aria-label={t("conversation.removeMode")}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </span>
          )}
          <PromptInputActions>
            {!waitForCompletion &&
              running &&
              (input.trim() || attachments.length > 0) &&
              !external && (
                <ChatToolbarButton
                  type="button"
                  disabled={pending || uploading || commandBusy}
                  onClick={onSteer}
                  title={t("conversation.steerInput")}
                  aria-label={t("conversation.steerInput")}
                >
                  {t("conversation.steerInput")}
                </ChatToolbarButton>
              )}
            {!waitForCompletion &&
              running &&
              (input.trim() || attachments.length > 0) && (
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
            {showMetrics && (
              <ContextUsage
                context={context}
                compacting={compacting}
                model={liveMetrics?.model}
              />
            )}
            <PluginComposerActionsSlot
              disabled={pending || uploading || commandBusy}
              onVoiceChange={setVoice}
              onInsertText={(text) => {
                const current = voiceInput.current;
                if (current.input.length + text.length + 1 > 1000000)
                  throw new Error("Draft exceeds size limit");
                current.onInput(
                  current.input + (current.input ? "\n" : "") + text,
                );
              }}
            />
            <PromptInputSubmit
              className="send-button"
              type="button"
              title={
                pending && !running
                  ? i18n.language.startsWith("zh")
                    ? "正在发送"
                    : "Sending"
                  : t(
                      running
                        ? "conversation.stop"
                        : executionMode === "plan"
                          ? "conversation.createPlan"
                          : executionMode === "goal"
                            ? "conversation.createGoal"
                            : "conversation.send",
                    )
              }
              aria-label={
                pending && !running
                  ? i18n.language.startsWith("zh")
                    ? "正在发送"
                    : "Sending"
                  : t(
                      running
                        ? "conversation.stop"
                        : executionMode === "plan"
                          ? "conversation.createPlan"
                          : executionMode === "goal"
                            ? "conversation.createGoal"
                            : "conversation.send",
                    )
              }
              disabled={
                !!voice ||
                (!running &&
                  (pending ||
                    commandBusy ||
                    uploading ||
                    (!input.trim() &&
                      !attachments.length &&
                      !references.length &&
                      !skill) ||
                    !modelAvailable(profiles, selection)))
              }
              onClick={running ? onCancel : onSend}
            >
              {running ? (
                <Square size={14} />
              ) : pending ? (
                <LoaderCircle size={17} className="tool-spinner" />
              ) : (
                <ArrowUp size={17} />
              )}
            </PromptInputSubmit>
          </PromptInputActions>
        </PromptInputToolbar>
      </PromptInputSurface>
    </ComposerRunPanel>
  );
}
