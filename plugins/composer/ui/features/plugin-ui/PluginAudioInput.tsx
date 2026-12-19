import { useComposerServices } from "../../services";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  CircleAlert,
  Download,
  LoaderCircle,
  Mic,
  Square,
  X,
} from "@yomni/ui/icons";
import type {
  PluginUiDescriptor,
  ComposerEdit,
  ComposerRequest,
} from "@yomni/contracts";
import { usePluginUi } from "@yomni/ui-runtime";
import { usePluginView } from "@yomni/ui-runtime";
import { captureAudio } from "./audio-recording";
import { PluginAudioFeedback } from "./PluginAudioFeedback";
import { composerDraftKey, useComposerDrafts } from "@yomni/plugin-sdk/composer-ui";

export type AudioPreview = {
  phase: "opening" | "recording" | "transcribing" | "polishing";
  text: string;
  notice: string;
};
export interface AudioComposerCallbacks {
  onVoiceChange?: ((preview: AudioPreview | null) => void) | undefined;
  onInsertText?: ((text: string) => void) | undefined;
}
const insertedText = (edits: readonly ComposerEdit[]) =>
  edits
    .filter(
      (edit): edit is Extract<ComposerEdit, { type: "insertText" }> =>
        edit.type === "insertText",
    )
    .map((edit) => edit.text)
    .join("\n");
export function PluginAudioInput({
  descriptor,
  disabled,
  onVoiceChange,
  onInsertText,
}: {
  descriptor: PluginUiDescriptor;
  disabled: boolean;
} & AudioComposerCallbacks) {
  const { services, scopedComposer, scopedPlugins, observePluginChanges } = useComposerServices();
  const { projectId, sessionId, accountKey } = usePluginUi({ select: "scope" });
  const { composerDraftRevision, readComposerDraft, updateComposerDraft } = useComposerDrafts(accountKey);
  const {
    view,
    executeCommand,
    busy,
    retry: reload,
    error: backendError,
  } = usePluginView(descriptor.id);
  const { i18n, t } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [state, setState] = useState<"idle" | AudioPreview["phase"]>("idle");
  const [preview, setPreview] = useState("");
  const [notice, setNotice] = useState("");
  const [levels, setLevels] = useState<number[]>(Array(64).fill(0));
  const callbacks = useRef({ onVoiceChange, onInsertText });
  callbacks.current = { onVoiceChange, onInsertText };
  const [error, setError] = useState("");
  const [dismissedError, setDismissedError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const capture = useRef<Awaited<ReturnType<typeof captureAudio>> | null>(null);
  const generation = useRef(0);
  const locked = useRef(false);
  const operation = useRef<string | null>(null);
  const streamId = useRef<string | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const stop = useRef<() => void>(() => {});
  const data = view?.audioInput;
  const ready = !!view && (data?.ready ?? true);
  const cancelOperation = async () => {
    const id = operation.current;
    operation.current = null;
    if (id)
      await scopedComposer(projectId, sessionId)
        .cancel(id)
        .catch(() => {});
  };
  const closeStream = async () => {
    const id = streamId.current;
    streamId.current = null;
    clearTimeout(pollTimer.current);
    if (id)
      await scopedComposer(projectId, sessionId)
        .call({
          id: descriptor.audioInput!.contributionId,
          operation: "execute",
          request: {
            locale: i18n.language,
            query: "",
            audioSession: { id, operation: "close" },
          },
        })
        .catch(() => {});
  };
  const cancel = () => {
    generation.current++;
    capture.current?.finish(true);
    capture.current = null;
    void cancelOperation();
    void closeStream();
    locked.current = false;
    setState("idle");
    setPreview("");
    setNotice("");
  };
  useEffect(() => {
    callbacks.current.onVoiceChange?.(
      state === "idle" ? null : { phase: state, text: preview, notice },
    );
  }, [state, preview, notice]);
  useEffect(
    () => () => {
      generation.current++;
      capture.current?.finish(true);
      capture.current = null;
      void cancelOperation();
      void closeStream();
      callbacks.current.onVoiceChange?.(null);
    },
    [projectId, sessionId],
  );
  useEffect(() => {
    if (disabled) cancel();
  }, [disabled]);
  async function start() {
    if (locked.current || disabled) return;
    locked.current = true;
    const current = ++generation.current;
    const key = composerDraftKey(projectId, sessionId || undefined);
    const revision = composerDraftRevision(key);
    const realtime = data?.realtime === true,
      optimize = data?.optimize === true;
    const language = i18n.language;
    let streaming = realtime,
      sequence = 0;
    let partialCall: Promise<void> | undefined;
    setError("");
    setNotice("");
    setPreview("");
    setLevels(Array(64).fill(0));
    setState("opening");
    const active = () => generation.current === current;
    async function call(request: ComposerRequest) {
      const requestId = crypto.randomUUID();
      operation.current = requestId;
      try {
        return (await scopedComposer(projectId, sessionId).call({
          requestId,
          id: descriptor.audioInput!.contributionId,
          operation: "execute",
          request,
        })) as readonly ComposerEdit[];
      } finally {
        if (operation.current === requestId) operation.current = null;
      }
    }
    try {
      const contributions = await scopedComposer(projectId, sessionId).list();
      const contribution = contributions.find(
        (item) => item.id === descriptor.audioInput!.contributionId,
      );
      if (
        !contribution?.audioInput ||
        contribution.id.slice(0, descriptor.owner.length + 1) !==
          descriptor.owner + "."
      )
        throw new Error("Audio contribution unavailable");
      if (generation.current !== current) return;
      stop.current = () => {
        void finish();
      };
      const recording = await captureAudio(
        contribution.audioInput.maxDurationSeconds,
        () => stop.current(),
        (level) => {
          if (active()) setLevels((previous) => [...previous.slice(1), level]);
        },
      );
      if (generation.current !== current) {
        recording.finish(true);
        return;
      }
      capture.current = recording;
      setState("recording");
      if (realtime) {
        streamId.current = crypto.randomUUID();
        pollTimer.current = setTimeout(poll, 600);
      }
      function poll() {
        if (!active() || !streaming || !capture.current || !streamId.current)
          return;
        const base64 = capture.current.drain();
        if (!base64) {
          pollTimer.current = setTimeout(poll, 600);
          return;
        }
        const id = streamId.current;
        partialCall = (async () => {
          try {
            const text = insertedText(
              await call({
                locale: language,
                query: "",
                audio: { mimeType: "audio/wav", base64 },
                audioSession: { id, operation: "chunk", sequence: sequence++ },
              }),
            );
            if (active() && streaming) setPreview(text);
          } catch {
            if (active() && streaming) {
              streaming = false;
              setNotice(
                zh
                  ? "实时识别暂不可用，停止后仍会完整转写"
                  : "Live transcription unavailable. Final transcription will still run.",
              );
              await closeStream();
            }
          }
          if (active() && streaming) pollTimer.current = setTimeout(poll, 600);
        })();
      }
      async function finish() {
        const recording = capture.current;
        if (!recording || generation.current !== current) return;
        capture.current = null;
        streaming = false;
        clearTimeout(pollTimer.current);
        try {
          const base64 = recording.finish();
          setState("transcribing");
          await cancelOperation();
          await partialCall;
          await closeStream();
          if (!active()) return;
          const edits = await call({
            locale: language,
            query: "",
            audio: { mimeType: "audio/wav", base64 },
            audioTask: "transcribe",
          });
          if (generation.current !== current) return;
          let text = insertedText(edits);
          if (!text.trim())
            throw new Error(zh ? "没有识别到语音" : "No speech detected");
          setPreview(text);
          if (optimize) {
            setState("polishing");
            try {
              const polished = insertedText(
                await call({
                  locale: language,
                  query: text,
                  audioTask: "polish",
                }),
              );
              if (polished.trim()) text = polished;
            } catch (cause) {
              if (active())
                setError(
                  `${zh ? "文字整理失败，已保留转写原文" : "Text cleanup failed; original transcription retained"}: ${String(cause)}`,
                );
            }
          }
          if (!active() || composerDraftRevision(key) !== revision) return;
          if (callbacks.current.onInsertText) {
            callbacks.current.onInsertText(text);
            return;
          }
          const draft = readComposerDraft(key);
          if (
            !updateComposerDraft(
              key,
              { input: draft.input + (draft.input ? "\n" : "") + text },
              revision,
            )
          )
            throw new Error("Draft unavailable");
        } catch (cause) {
          if (generation.current === current) setError(String(cause));
        } finally {
          if (generation.current === current) {
            void closeStream();
            operation.current = null;
            locked.current = false;
            setState("idle");
            setPreview("");
          }
        }
      }
    } catch (cause) {
      if (generation.current === current) {
        locked.current = false;
        setError(String(cause));
        setState("idle");
      }
    }
  }
  const active = state !== "idle";
  const pending =
    busy ||
    data?.preparing ||
    state === "opening" ||
    state === "transcribing" ||
    state === "polishing";
  const preparing = busy || data?.preparing;
  // A failed background view is not a failed recording. Retrying that
  // lookup must never open the microphone or download a voice model.
  const loadFailed = !view && !!backendError;
  const failure = !pending ? error || data?.error || (!loadFailed && backendError) || "" : "";
  const progress = preparing ? data?.progress : undefined;
  const percent =
    progress?.completed !== undefined && progress.total !== undefined
      ? Math.min(100, Math.floor((progress.completed / progress.total) * 100))
      : undefined;
  const phase =
    progress?.label ??
    (preparing
      ? zh
        ? "准备语音输入"
        : "Preparing voice input"
      : state === "polishing"
        ? zh
          ? "正在整理文字"
          : "Cleaning up text"
        : state === "transcribing"
          ? zh
            ? "正在转写"
            : "Transcribing"
          : zh
            ? "正在打开麦克风"
            : "Opening microphone");
  const label = loadFailed ? t("actionBar.reloadVoice", "Reload voice input") : pending
    ? `${phase}${percent === undefined ? "" : ` ${percent}%`}`
    : state === "recording"
      ? zh
        ? "停止录音"
        : "Stop recording"
      : ready
        ? zh
          ? "语音输入"
          : "Voice input"
        : failure
          ? zh
            ? "重试语音准备"
            : "Retry voice preparation"
          : zh
            ? "准备语音输入"
            : "Prepare voice input";
  const formatBytes = (bytes: number) =>
    bytes >= 1024 * 1024
      ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
      : `${(bytes / 1024).toFixed(1)} KB`;
  const detail =
    progress?.completed === undefined
      ? undefined
      : `${formatBytes(progress.completed)}${progress.total === undefined ? "" : ` / ${formatBytes(progress.total)}`}`;
  const failureLabel =
    !ready && data?.progress?.label
      ? `${data.progress.label}${zh ? "失败" : " failed"}`
      : zh
        ? "语音输入失败"
        : "Voice input failed";
  const retry = () => {
    setError("");
    setDismissedError("");
    if (loadFailed) reload();
    else if (ready) void start();
    else if (descriptor.audioInput?.prepareCommand)
      void executeCommand(descriptor.audioInput.prepareCommand, {});
  };
  return (
    <div
      className={`plugin-audio-input${active ? " plugin-audio-active" : ""}`}
    >
      {active && (
        <Tooltip content={zh ? "取消" : "Cancel"}>
          <button
            type="button"
            className="plugin-audio-cancel"
            aria-label={zh ? "取消语音输入" : "Cancel voice input"}
            onClick={cancel}
          >
            <X size={18} />
          </button>
        </Tooltip>
      )}
      {active &&
        (state === "recording" ? (
          <div
            className="plugin-audio-waveform"
            role="img"
            aria-label={zh ? "正在录音" : "Recording"}
          >
            {levels.map((level, index) => (
              <span
                key={index}
                style={{
                  transform: `scaleY(${Math.max(0.12, level)})`,
                  opacity: 0.35 + level * 0.65,
                }}
              />
            ))}
          </div>
        ) : (
          <span className="plugin-audio-phase" role="status">
            {phase}
          </span>
        ))}
      <Tooltip content={label}>
        <button
          ref={button}
          type="button"
          aria-label={label}
          aria-pressed={state === "recording"}
          data-failed={!!failure || loadFailed}
          disabled={
            disabled ||
            !!pending ||
            (!view && !backendError) ||
            (!ready && !loadFailed && !descriptor.audioInput?.prepareCommand)
          }
          onClick={() => (state === "recording" ? stop.current() : retry())}
        >
          {pending && percent !== undefined ? (
            <span
              className="plugin-audio-progress"
              role="progressbar"
              aria-label={phase}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              style={
                { "--audio-progress": `${percent * 3.6}deg` } as CSSProperties
              }
            >
              <span>{percent}%</span>
            </span>
          ) : pending ? (
            <LoaderCircle size={18} className="plugin-audio-spinner" />
          ) : state === "recording" ? (
            <Square size={14} fill="currentColor" />
          ) : ready ? (
            <Mic size={18} />
          ) : failure || loadFailed ? (
            <CircleAlert size={18} />
          ) : (
            <Download size={18} />
          )}
        </button>
      </Tooltip>
      {((pending && !active) || (failure && failure !== dismissedError)) && (
        <PluginAudioFeedback
          anchor={button.current}
          label={failure ? failureLabel : label}
          {...(detail === undefined ? {} : { detail })}
          {...(percent === undefined ? {} : { percent })}
          {...(failure ? { error: failure } : {})}
          zh={zh}
          onRetry={retry}
          onDismiss={() => setDismissedError(failure)}
        />
      )}
    </div>
  );
}
