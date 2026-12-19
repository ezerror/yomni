import { matchesSend, useInputPreferences } from "@yomni/ui-runtime/preference-storage";
import { useComposerServices } from "../../services";
import { CodeReviewAnnotations } from "@yomni/ui-runtime";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { domainProjectId } from "../../app/project-scope";
import { useStableEvent } from "./useStableEvent";
import { Button, IconButton } from "@yomni/ui/primitives";
import { createPortal } from "react-dom";
import { InlineReferenceLink, InlineReferenceList, FileTypeIcon } from "@yomni/ui";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  ChatAttachments,
  ChatToolbarButton,
  PromptInputSurface,
  PromptInputTextarea,
  PromptInputToolbar,
  PromptInputActions,
  PromptInputSubmit,
  ComposerModeMenuItem,
  ComposerModeIndicator,
  useActionBarLayoutMenu,
} from "@yomni/ui/chat";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import {
  Bot, AtSign,
  ArrowUp,
  Play,
  Square,
  Paperclip,
  X,
  Command,
  Brain,
  Gauge,
  Plus,
  SlidersHorizontal,
  Target,
} from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import type { ModelProfile, ModelSelection } from "@yomni/contracts";
import { ModelMenu } from "./ModelMenu";
import { ApplicationContribution } from "@yomni/ui-runtime";
import { ContextUsage } from "./ContextUsage";
import { contextOccupancy } from "./context-usage";
import { PluginComposerActionsSlot } from "../plugin-ui/PluginComposerSlot";
import type { AudioPreview } from "../plugin-ui/PluginAudioInput";
import { PluginAudioDraft } from "../plugin-ui/PluginAudioDraft";
import { AttachmentThumbnail } from "@yomni/ui-runtime";
import { BrowserAnnotationAttachments } from "./BrowserAnnotationAttachments";
import { AttachmentImagePreview } from "@yomni/ui-runtime";
import { useComposerCommands } from "./useComposerCommands";
import { usePluginComposerModes } from "./usePluginComposerModes";
import { ComposerModeSettings } from "./ComposerModeSettings";
import { ComposerMentions, type MentionNavigation } from "./ComposerMentions";
import { modelAvailable } from "./model-availability";
import { ComposerRunPanel, type RunPanelActivity } from "./ComposerRunPanel";
import { composerInlineToken, composerSkillMarker as skillMarker } from "@yomni/plugin-sdk/composer-ui";
import { ResumeAction, useResumeOffer } from "./ResumeAction";
import { ScheduleMessageAction } from "./ScheduleMessageAction";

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
  if (node instanceof HTMLElement && node.dataset.composerInline) return node.dataset.composerInline;
  if (node instanceof HTMLElement && node.dataset.composerSkill)
    return skillMarker;
  if (node.nodeName === "BR") return "\n";
  return (
    [...node.childNodes].map(richText).join("") +
    (node.nodeName === "DIV" ? "\n" : "")
  );
}
const readRichInput = (root: HTMLElement) =>
  root.firstChild?.nodeType === Node.TEXT_NODE && root.firstChild === root.lastChild
    ? root.firstChild.textContent ?? ""
    : [...root.childNodes].map(richText).join("");

function richSelection(root: HTMLElement): { start: number; end: number } {
  const selection = window.getSelection();
  if (
    !selection?.rangeCount ||
    !root.contains(selection.anchorNode) ||
    !root.contains(selection.focusNode)
  ) {
    const end = readRichInput(root).length;
    return { start: end, end };
  }
  const range = selection.getRangeAt(0);
  const offset = (node: Node, position: number) => {
    if (node === root.firstChild && node.nodeType === Node.TEXT_NODE) return position;
    const prefix = document.createRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(node, position);
    return richText(prefix.cloneContents()).length;
  };
  const start = offset(range.startContainer, range.startOffset);
  return { start, end: range.collapsed ? start : offset(range.endContainer, range.endOffset) };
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

type InlineSlot = { token: string; element: HTMLSpanElement };
function renderRichInput(
  root: HTMLElement, value: string, tokens: readonly string[],
  skill?: { id: string; name: string },
): InlineSlot[] | undefined {
  const current = Array.from(root.querySelectorAll<HTMLElement>("[data-composer-inline]"));
  if (readRichInput(root) === value &&
      root.querySelector<HTMLElement>("[data-composer-skill]")?.dataset.composerSkill === skill?.id &&
      current.length === tokens.length &&
      current.every(node => tokens.includes(node.dataset.composerInline!))) return;
  const oldCaret = richSelection(root).start;
  const slots: InlineSlot[] = [];
  root.replaceChildren();
  for (const part of value.split(/(\uFFFC|\uFFF9[^\uFFFB]*\uFFFB)/g)) {
    if (!part) continue;
    if (part === skillMarker && skill) {
      const token = document.createElement("span");
      token.className = "composer-inline-skill";
      token.contentEditable = "false";
      token.dataset.composerSkill = skill.id;
      token.textContent = skill.name;
      root.append(token);
    } else if (tokens.includes(part)) {
      const token = document.createElement("span");
      token.className = "yomni-inline-reference";
      token.contentEditable = "false";
      token.dataset.composerInline = part;
      if (!current.some(node => node.dataset.composerInline === part)) token.dataset.new = "";
      const element = document.createElement("span");
      token.append(element);
      slots.push({token:part, element});
      root.append(token);
    } else root.append(document.createTextNode(part));
  }
  if (root.ownerDocument.activeElement === root) placeRichCaret(root, Math.min(oldCaret, value.length));
  return slots;
}

function uploadName(file: File, index: number): string {
  if (file.name.trim()) return file.name;
  const extension = clipboardExtension[file.type] ?? "bin";
  return `clipboard-${new Date().toISOString().replace(/[:.]/g, "-")}-${index + 1}.${extension}`;
}

import type { ChatComposerProps as Props } from "@yomni/plugin-sdk/composer-ui";
export function ChatComposer({
  toolbarContext,
  describeReference,
  renderReferenceTools,
  inlineChoices = [],
  launchApprovalMode,
  modeSettings,
  showMetrics = true,
  skill,
  onSkill,
  turnAgent,
  onTurnAgent,
  listTurnAgents,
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
  sessionMetrics,
  liveMetrics,
  liveStartedAt,
  runKey,
  runActivity = "waiting",
  runOutcome,
  compacting = false,
  input,
  onInput: updateInput,
  selection,
  selectionLocked = false,
  onSelection,
  profiles,
  running,
  waitForCompletion = false,
  pending,
  onSend,
  onResume,
  onResumeNotice,
  onScheduleMessage,
  onSideChat,
  onCommandMessage,
  executionMode,
  onExecutionMode,
  advancedModeAvailable,
  onSteer,
  onCancel,
  onEscape,
  onSettings,
}: Props & { onResumeNotice(text: string): Promise<void> }): React.JSX.Element {
  const platform = useApplicationPlatform();
  const { services, scopedComposer, scopedPlugins, observePluginChanges } =
    useComposerServices();
  const { t, i18n } = useTranslation("core");
  const ordinary: Array<Props["references"][number]> = [];
  const inline = references.flatMap(ref => {
    const info = describeReference?.(ref);
    if (!info) { ordinary.push(ref); return []; }
    return [{...info, ref, token:composerInlineToken(ref)}];
  });
  const rich = !!skill || inline.length > 0;
  const [slots, setSlots] = useState<InlineSlot[]>([]);
  const pendingCaret = useRef<number | null>(null);
  const lastSelection = useRef<{start:number;end:number;value:string} | null>(null);
  function onInput(next:string) {
    if (inline.some(item => !next.includes(item.token))) {
      onReferences(references.filter(ref => !describeReference?.(ref) || next.includes(composerInlineToken(ref))));
      if (!skill && !inline.some(item => next.includes(item.token))) pendingCaret.current = textarea.current ? richSelection(textarea.current).start : next.length;
    }
    updateInput(next);
  }
  const [caret, setCaret] = useState(input.length);
  const beforeCaret = input.slice(0, caret);
  const slashMatch = /(?:^|\s)\/([^\s/]*)$/.exec(beforeCaret);
  const slashIndex = slashMatch ? beforeCaret.lastIndexOf("/") : -1;
  const currentProfile = profiles.find((p) => p.id === selection.profileId);
  const external = currentProfile?.connection?.kind === "agent";
  const managedSkills = !external && (!selection.harness ||
    ["yomni.default-agent.runtime", "yomni.pi-agent.runtime"].includes(selection.harness));
  const commands = useComposerCommands(
    projectId,
    input,
    slashMatch?.[1] ?? null,
    sessionId,
    managedSkills,
  );
  const pluginModes = usePluginComposerModes();
  const inputLayout = useActionBarLayoutMenu();
  const activePluginMode = pluginModes.modes.find((mode) => mode.enabled);
  const changeComposerModes = async (
    changes: Parameters<typeof pluginModes.changeModes>[0],
    nextExecutionMode?: "default" | "goal",
  ) => {
    try {
      return await pluginModes.changeModes(
        changes,
        nextExecutionMode ? () => onExecutionMode(nextExecutionMode) : undefined,
      );
    } catch {
      onAttachmentError?.(
        i18n.language.startsWith("zh")
          ? "无法切换输入模式，请重试。"
          : "Couldn't switch the input mode. Try again.",
      );
      return false;
    }
  };
  const disableActiveModes = (except?: string) =>
    pluginModes.modes
      .filter((mode) => mode.enabled && mode.id !== except)
      .map((mode) => ({ id: mode.id, enabled: false }));
  const changePluginMode = (id: string, enabled: boolean) =>
    changeComposerModes(
      [...(enabled ? disableActiveModes(id) : []), { id, enabled }],
      enabled ? "default" : undefined,
    );
  const changeExecutionMode = (mode: "default" | "goal") =>
    changeComposerModes(mode === "goal" ? disableActiveModes() : [], mode);
  const mentionNavigation = useRef<MentionNavigation>(null);
  const mention = /(?:^|[\s\p{Script=Han}，。；：、！？\uFFFB])@([^\s@\uFFFB]*)$/u.exec(beforeCaret);
  const [mentionDismissed, setMentionDismissed] = useState<string | null>(null);
  const [inviting,setInviting]=useState(false);
  const mentionOpen = (inviting || (!!mention && mentionDismissed !== input)) && !pending;
  function closeMentions(){setInviting(false);setMentionDismissed(input);}
  useEffect(() => {
    setMentionDismissed(null);setInviting(false);
  }, [input,sessionId,projectId,pending]);
  function handleMentionKey(event: React.KeyboardEvent) {
    if (turnAgent && !input && event.key === "Backspace" && !pending && !event.nativeEvent.isComposing && !event.repeat) {
      onTurnAgent?.(undefined);
    } else if (mentionOpen && event.key === "Escape") {
      closeMentions();
    } else if (
      mentionOpen && !event.shiftKey &&
      ["ArrowUp", "ArrowDown", "Enter"].includes(event.key)
    ) {
      mentionNavigation.current?.key(event.key);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  const query = (slashMatch?.[1] ?? "").toLowerCase();
  const commandArguments = /^\/([^\s]+)\s+(.+)$/.exec(input);
  const candidates = !commands.open ? [] : [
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
    ...(onSideChat && /^\/[^\s/]*$/.test(input)
      ? [{
          id: "host.side",
          title: t("sideChat.new"),
          aliases: ["side"],
        }]
      : []),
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
  const inputPreferences = useInputPreferences();
  const [voice, setVoice] = useState<AudioPreview | null>(null);
  const voiceInput = useRef({ input, onInput });
  voiceInput.current = { input, onInput };
  useEffect(() => {
    setVoice(null);
  }, [projectId, sessionId]);
  const [argumentItems, setArgumentItems] = useState<
    readonly import("@yomni/contracts").ComposerCandidate[]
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
      void scopedComposer(projectId, sessionId)
        .call({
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
    if (id === "host.goal" && (!advancedModeAvailable || running)) return;
    if ((id === "host.goal" || id.startsWith("plugin-mode:")) && pluginModes.busy)
      return;
    commands.dismiss();
    commands.remember(id);
    if (id === "host.side" && onSideChat) {
      const question = /^\/side(?:\s+([\s\S]*))?$/i.exec(input.trim())?.[1]?.trim() ?? "";
      setCommandBusy(true);
      try {
        if (await onSideChat(question, question ? (attachments ?? []).map((file) => file.id) : [])) {
          onInput("");
          if (question) onAttachments?.([]);
        }
      } catch {
        onAttachmentError?.(t("sideChat.openFailed"));
      } finally {
        setCommandBusy(false);
      }
      return;
    }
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
    if (id === "host.goal") {
      if (!(await changeExecutionMode("goal"))) return;
      onInput(input.replace(/^\/\S+\s*/, ""));
      textarea.current?.focus();
      return;
    }
    if (id.startsWith("plugin-mode:")) {
      const mode = pluginModes.modes.find(
        (item) => item.id === id.slice("plugin-mode:".length),
      );
      if (!mode) return;
      if (!(await changePluginMode(mode.id, !mode.enabled))) return;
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
        const draft = await services.conversations.create(
          domainProjectId(projectId),
        );
        commandSessionId = draft.id;
      }
      const result = await scopedComposer(
        projectId,
        configurationCommand ? undefined : commandSessionId,
      ).call({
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
      const ids = [
        ...new Set(
          result.flatMap((edit) =>
            edit.type === "attach" ? edit.attachmentIds : [],
          ),
        ),
      ];
      const added = ids.length ? await services.attachments.resolve(ids) : [];
      const merged = [
        ...new Map(
          [...attachments, ...added].map((file) => [file.id, file]),
        ).values(),
      ];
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
              new CustomEvent("yomni.composer-configure", {
                detail: edit.uiId,
              }),
            );
        window.dispatchEvent(new Event("yomni.composer-state"));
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
  const cliConfig = currentProfile?.modelConfigurations?.[selection.model];
  const attachmentsDisabled =
    external && !cliConfig?.cliImages && !cliConfig?.cliFiles;
  const mounted = useRef(true);
  const utilityMenu = useRef<HTMLDetailsElement>(null);
  const [modeMenu, setModeMenu] = useState<HTMLDivElement | null>(null);
  const dismissMode = (
    event: MouseEvent<HTMLButtonElement>,
    change: () => Promise<boolean>,
  ) => {
    if (event.detail === 0)
      utilityMenu.current
        ?.querySelector("summary")
        ?.focus({ preventScroll: true });
    void change();
  };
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
    import("@yomni/contracts").Attachment | null
  >(null);
  const [pasteNotice, setPasteNotice] = useState("");
  const historyIndex = useRef(-1);
  const historyDraft = useRef("");
  const textarea = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => {
      const editor = textarea.current;
      if (!editor?.checkVisibility({ visibilityProperty: true })) return;
      const doc = editor.ownerDocument;
      const active = doc.activeElement;
      if (active !== editor && active?.closest('input, textarea, [contenteditable="true"], [role="dialog"]')) return;
      const dialog = doc.querySelector('dialog[open], [role="dialog"][data-state="open"]');
      if (dialog && !dialog.contains(editor)) return;
      editor.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocus, focusRequest]);
  function rememberSelection(editor: HTMLElement) {
    const selection = editor instanceof HTMLTextAreaElement
      ? {start: editor.selectionStart, end: editor.selectionEnd}
      : richSelection(editor);
    lastSelection.current = {...selection, value:input};
    setCaret(selection.start);
  }
  function pickReference(ref: Props["references"][number], mentionStart?: number) {
    if (pending || commandBusy || uploading) return;
    if (utilityMenu.current) utilityMenu.current.open = false;
    const entry = inline.find(item => item.ref.providerId === ref.providerId && item.ref.resourceId === ref.resourceId);
    const selection = mentionStart !== undefined ? {start:mentionStart,end:caret} :
      lastSelection.current?.value === input ? lastSelection.current : {start:input.length,end:input.length};
    // A repeated display name must never share the editable range of a different account.
    let candidate = ref;
    for (let i = 2; !entry && inline.some(item => item.token === composerInlineToken(candidate)); ++i)
      candidate = {...ref, title: ref.title + " · " + i};
    const token = composerInlineToken(candidate);
    const remove = !!entry && mentionStart === undefined;
    const start = remove ? input.indexOf(entry.token) : selection.start;
    const end = remove ? start + entry.token.length : selection.end;
    const insert = entry ? "" : token;
    const next = start < 0 ? input : input.slice(0,start) + insert + input.slice(end);
    const keep = references.filter(item => !describeReference?.(item) || (next.includes(composerInlineToken(item)) && (!remove || item !== entry.ref)));
    if (!entry) keep.push(candidate);
    onReferences(keep);
    pendingCaret.current = start < 0 ? next.length : start + insert.length;
    setCaret(pendingCaret.current);
    updateInput(next);
  }
  const signature = JSON.stringify(inline.map(item=>item.token));
  useLayoutEffect(() => {
    const editor = textarea.current;
    if (!editor) return;
    if (editor instanceof HTMLDivElement) {
      const changed = renderRichInput(editor,input,inline.map(item=>item.token),skill);
      if (changed) setSlots(changed);
    } else if (slots.length) setSlots([]);
    if (pendingCaret.current !== null) {
      const position = Math.min(pendingCaret.current,input.length);
      pendingCaret.current = null;
      editor.focus({preventScroll:true});
      placeComposerCaret(editor,position);
      lastSelection.current={start:position,end:position,value:input};
    }
  }, [input, skill?.id, skill?.name, signature]);

  useEffect(() => {
    if (!pasteNotice) return;
    const timer = window.setTimeout(() => setPasteNotice(""), 3000);
    return () => window.clearTimeout(timer);
  }, [pasteNotice]);
  function acceptAttachments(
    added: readonly import("@yomni/contracts").Attachment[],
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
    if (mounted.current) onAttachments?.([...attachments, ...added]);
  }
  const fileSources = useRef(new Map<string, string>());
  const receiveFileAttachment = useStableEvent(
    (value: {
      projectId?: string;
      sessionId?: string;
      sourcePath: string;
      attachment: import("@yomni/contracts").Attachment;
    }) => {
      const editor = textarea.current;
      if (
        (editor && !editor.checkVisibility({ visibilityProperty: true })) ||
        value.projectId !== domainProjectId(projectId) ||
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
    () => platform.ui.onFileAttachment(receiveFileAttachment),
    [receiveFileAttachment],
  );
  async function attach(files?: Iterable<File>, pastedText?: string) {
    if (attachmentsDisabled || uploadPending.current || pending || commandBusy)
      return;
    uploadPending.current = true;
    setUploading(true);
    try {
      const selectedFiles = files ? Array.from(files) : undefined;
      const added = selectedFiles
        ? await services.attachments.uploadMany(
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
        : await services.attachments.importFiles(
            await platform.dialogs.pickPaths({
              kind: "file",
              multiple: true,
            }),
          );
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
  const hasDraft = !!(input.replace(/\uFFF9[^\uFFFB]*\uFFFB/g, "").trim() || attachments.length || ordinary.length || skill);
  const offer = useResumeOffer(projectId, sessionId, onResume ? runKey : undefined, pending, onResumeNotice);
  const resume = !running && executionMode !== "goal" && !hasDraft && !inline.length && offer.visible
    ? onResume : undefined;
  const submitLabel = t(
    pending && !running ? "conversation.sending"
      : running ? "conversation.stop"
      : resume ? "conversation.resume"
      : executionMode === "goal" ? "conversation.createGoal"
      : "conversation.send",
  );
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
        <CodeReviewAnnotations
          files={attachments}
          locale={i18n.language}
          disabled={pending || uploading || commandBusy}
          onRemove={(id) => onAttachments?.(attachments.filter((file) => file.id !== id))}
        />
        {attachments.some((file) => !file.browserAnnotation && !file.codeReviewAnnotation) && (
          <div className="attachment-list">
            {attachments
              .filter((file) => !file.browserAnnotation && !file.codeReviewAnnotation)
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
        {slots.map(({token,element},index) => {
          const item = inline.find(i => i.token === token);
          return item && createPortal(
            <InlineReferenceLink
              label={item.label}
              icon={item.icon}
              status={item.status}
              summary={item.summary}
              detail={item.detail}
              action={item.action}
            >{item.ref.title}</InlineReferenceLink>,
            element, String(index)
          );
        })}
        {(turnAgent || !!ordinary.length) && (
          <div className="attachment-list">
            {turnAgent && (
              <span className="attachment-chip composer-agent-chip">
                <Bot size={14} aria-hidden="true" />
                <span>@{turnAgent.name}</span>
                <Tooltip content={t("attachments.remove", { name: turnAgent.name })}>
                  <IconButton
                    type="button"
                    variant="ghost"
                    disabled={pending || commandBusy}
                    aria-label={t("attachments.remove", { name: turnAgent.name })}
                    onClick={() => {
                      onTurnAgent?.(undefined);
                      textarea.current?.focus();
                    }}
                  >
                    <X size={13} />
                  </IconButton>
                </Tooltip>
              </span>
            )}
            {ordinary.map((item) => (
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
        {(listTurnAgents || (toolbarContext && !domainProjectId(projectId) && !running)) &&
          onTurnAgent && !turnAgent && !pending && !input && !skill && !voice &&
          !attachments.length && !references.length && !pasteNotice && (
            <Button
              className="composer-invite"
              type="button"
              variant="ghost"
              size="small"
              aria-expanded={inviting}
              disabled={commandBusy || uploading}
              onClick={() => {
                setInviting(!inviting);
                textarea.current?.focus();
              }}
            >
              <AtSign size={14} />
              {t("conversation.inviteBot")}
            </Button>
          )}
        {!rich && (
          <PromptInputTextarea
            onBlur={event => rememberSelection(event.currentTarget)}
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
              if (onSideChat && event.key === "Enter" && !event.shiftKey && /^\/side(?:\s|$)/i.test(input.trim())) {
                event.preventDefault();
                void executeCommand("host.side");
                return;
              }
              if (handleMentionKey(event)) return;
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
              if (event.key === "Escape" && onEscape?.()) {
                event.preventDefault();
                event.stopPropagation();
                return;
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
              if (matchesSend(event, inputPreferences.send)) {
                event.preventDefault();
                if (!voice && !pluginModes.busy) onSend();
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
        {rich && (
          <div
            onBlur={event => rememberSelection(event.currentTarget)}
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
              if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey) {
                const { start, end } = richSelection(event.currentTarget);
                if (start === end) {
                  const token = inline.find(item => event.key === "Backspace"
                    ? input.slice(0,start).endsWith(item.token)
                    : input.startsWith(item.token, start));
                  if (token) {
                    event.preventDefault();
                    if (!event.repeat) pickReference(token.ref);
                    return;
                  }
                }
              }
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
              if (handleMentionKey(event)) return;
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
              if (event.key === "Escape" && onEscape?.()) {
                event.preventDefault();
                event.stopPropagation();
                return;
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
                matchesSend(event, inputPreferences.send) &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                if (!uploading && !voice && !pluginModes.busy) onSend();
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
            describeReference={describeReference}
            editor={textarea}
            projectId={projectId}
            sessionId={sessionId}
            agentsOnly={inviting}
            query={inviting ? "" : mention?.[1] ?? ""}
            onClose={closeMentions}
            listTurnAgents={onTurnAgent ? listTurnAgents : undefined}
            onSelect={(item) => {
              if (!("reference" in item) && describeReference?.(item)) {
                pickReference(item,beforeCaret.lastIndexOf("@"));
                closeMentions();
                return;
              }
              if ("reference" in item) onTurnAgent?.(item);
              else {
                const next = new Map(
                  [...references, item].map((ref) => [
                    JSON.stringify([ref.providerId, ref.resourceId]),
                    ref,
                  ]),
                );
                onReferences([...next.values()]);
              }
              if(inviting){closeMentions();textarea.current?.focus();return;}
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
                  {item.id === "host.goal" ? (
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
                    {commands.skills.some((skill) => skill.origin === "workspace" && `skill:${skill.id}` === item.id)
                      ? "SSH"
                      : item.id.startsWith("skill:")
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
            onToggle={event => {
              const menu = event.currentTarget;
              const box = menu.closest(".composer");
              if (!menu.open || !box) return;
              const bounds = box.getBoundingClientRect();
              const origin = menu.getBoundingClientRect();
              menu.style.setProperty("--add-width", bounds.width + "px");
              menu.style.setProperty("--add-left", bounds.left - origin.left + "px");
              menu.style.setProperty("--add-offset", origin.bottom - bounds.top + 5 + "px");
              menu.style.setProperty("--add-height", Math.max(96, bounds.top - 48) + "px");
            }}
            className="composer-utility-menu"
            onKeyDown={(event) => {
              if (["ArrowDown","ArrowUp"].includes(event.key) && event.currentTarget.open) {
                const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
                if (buttons.length) {
                  event.preventDefault();
                  const index = buttons.indexOf(event.target as HTMLButtonElement);
                  const delta = event.key === "ArrowDown" ? 1 : -1;
                  buttons[index < 0 && delta < 0 ? buttons.length - 1 : (index + delta + buttons.length) % buttons.length]?.focus();
                }
              }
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
              {(advancedModeAvailable || executionMode === "goal") && (
                <ComposerModeMenuItem
                  label={t("conversation.modeGoal")}
                  icon="target"
                  selected={executionMode === "goal"}
                  disabled={
                    running || pending || commandBusy || pluginModes.busy
                  }
                  onSelect={(event) => {
                    const menu = event.currentTarget.closest("details")!;
                    menu.open = false;
                    menu.querySelector("summary")?.focus();
                    void changeExecutionMode(
                      executionMode === "goal" ? "default" : "goal",
                    );
                  }}
                />
              )}
              {pluginModes.modes.map((mode) => (
                <ComposerModeMenuItem
                  key={mode.id}
                  label={mode.title}
                  icon={mode.icon}
                  selected={mode.enabled}
                  disabled={running || pending || pluginModes.busy}
                  onSelect={(event) => {
                    event.currentTarget.closest("details")!.open = false;
                    void changePluginMode(mode.id, !mode.enabled);
                  }}
                />
              ))}
              {modeSettings && <div ref={setModeMenu} />}
              <InlineReferenceList
                title={i18n.language.startsWith("zh") ? "连接器" : "Connectors"}
                disabled={pending || uploading || commandBusy}
                rows={inlineChoices.map(({reference,icon,detail}) => ({
                  key: reference.resourceId, icon, detail, label:reference.title,
                  selected:inline.some(item=>item.ref.resourceId === reference.resourceId && item.ref.providerId === reference.providerId),
                  onSelect:()=>pickReference(reference),
                }))}
              />
              {inputLayout.hasGroups && (
                <button
                  type="button"
                  onClick={() => {
                    if (utilityMenu.current) {
                      utilityMenu.current.open = false;
                      utilityMenu.current.querySelector("summary")?.focus();
                    }
                    inputLayout.open();
                  }}
                >
                  <SlidersHorizontal size={15} />
                  <span>{t("actionBar.editInput", "Edit input area")}</span>
                </button>
              )}
            </div>
          </details>
          {toolbarContext}
          {renderReferenceTools?.(pickReference)}
          <ApplicationContribution
            slot="yomni.composer.approval-menu"
            preload
            ownerProps={{ launchApprovalMode, projectId: domainProjectId(projectId), running }}
          />
          {executionMode !== "default" && (
            <ComposerModeIndicator
              label={t("conversation.modeGoal")}
              icon="target"
              dismiss={{
                label: `${t("conversation.removeMode")} · ${t("conversation.modeGoal")}`,
                disabled: running || pending || commandBusy || pluginModes.busy,
                onClick: (event) =>
                  dismissMode(event, () => changeExecutionMode("default")),
              }}
            />
          )}
          {activePluginMode && (
            <ComposerModeIndicator
              label={activePluginMode.title}
              icon={activePluginMode.icon}
              dismiss={{
                label: `${t("conversation.removeMode")} · ${activePluginMode.title}`,
                disabled: running || pending || pluginModes.busy,
                onClick: (event) =>
                  dismissMode(event, () => changePluginMode(activePluginMode.id, false)),
              }}
            />
          )}
          {modeSettings && (
            <ComposerModeSettings
              key={modeSettings.projectId}
              {...modeSettings}
              menu={modeMenu}
              running={running}
            />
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
            {(inputPreferences.voice || voice) && (
              <PluginComposerActionsSlot
                disabled={pending || uploading || commandBusy}
                onVoiceChange={setVoice}
                onInsertText={(text) => {
                  const current = voiceInput.current;
                  current.onInput(
                    current.input + (current.input ? "\n" : "") + text,
                  );
                }}
              />
            )}
            <ModelMenu
              profiles={profiles}
              selection={selection}
              projectId={projectId}
              sessionId={sessionId}
              disabled={selectionLocked || (!running && pending) || commandBusy}
              nextTurn={running && !selectionLocked}
              onChange={onSelection}
              onSettings={onSettings}
            />
            {showMetrics && (
              <ContextUsage
                context={context}
                compacting={compacting}
                model={liveMetrics?.model ?? sessionMetrics?.model}
                sessionMetrics={sessionMetrics}
                liveMetrics={liveMetrics}
              />
            )}
            {onScheduleMessage && executionMode === "default" && (
              <ScheduleMessageAction
                schedule={onScheduleMessage}
                disabled={pending || uploading || commandBusy || !!voice}
                restriction={attachments.length || references.length || skill || input.includes(skillMarker)
                  ? t("conversation.scheduleMessage.textOnly")
                  : !input.trim() || !modelAvailable(profiles, selection)
                    ? t("conversation.scheduleMessage.missingInput") : ""}
              />
            )}
            <ResumeAction offer={offer} enabled={!!resume && !pending} label={submitLabel}>
              <PromptInputSubmit
                className="send-button"
                aria-label={submitLabel}
                onContextMenu={resume && offer.dismiss ? event => event.currentTarget.focus({ preventScroll: true }) : undefined}
                disabled={
                  !!voice || (!!resume && offer.busy) ||
                  (!running &&
                    (pending ||
                      commandBusy ||
                      pluginModes.busy ||
                      uploading ||
                      (!hasDraft && !resume) ||
                      !modelAvailable(profiles, selection)))
                }
                onClick={running ? onCancel : (resume ?? onSend)}
              >
                {running ? <Square size={14} /> : resume ? <Play size={15} /> : <ArrowUp size={17} />}
              </PromptInputSubmit>
            </ResumeAction>
          </PromptInputActions>
        </PromptInputToolbar>
      </PromptInputSurface>
    </ComposerRunPanel>
  );
}
