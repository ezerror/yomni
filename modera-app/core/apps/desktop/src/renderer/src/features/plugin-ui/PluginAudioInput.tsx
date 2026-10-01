import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert, Download, LoaderCircle, Mic, Square, X } from "lucide-react";
import type { PluginUiDescriptor, ComposerEdit } from "@modera/contracts";
import { usePluginUi } from "./PluginUiProvider";
import { usePluginView } from "./usePluginView";
import { captureAudio } from "./audio-recording";
import { PluginAudioFeedback } from "./PluginAudioFeedback";
import { composerDraftKey, composerDraftRevision, readComposerDraft, updateComposerDraft } from "../../app/composer-draft-store";

export function PluginAudioInput({ descriptor, disabled }: { descriptor: PluginUiDescriptor; disabled: boolean }) {
  const { projectId, sessionId } = usePluginUi();
  const { view, act, busy, error: backendError } = usePluginView(descriptor.id);
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [state, setState] = useState<"idle" | "opening" | "recording" | "transcribing">("idle");
  const [error, setError] = useState("");
  const [dismissedError, setDismissedError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const capture = useRef<Awaited<ReturnType<typeof captureAudio>> | null>(null);
  const generation = useRef(0);
  const locked = useRef(false);
  const operation = useRef<string | null>(null);
  const stop = useRef<() => void>(() => {});
  const data = view?.audioInput;
  const ready = !!view && (data?.ready ?? true);
  const cancelOperation = () => { if (operation.current) void window.modera.composer.cancel(operation.current).catch(() => {}); operation.current = null; };
  const cancel = () => { generation.current++; capture.current?.finish(true); capture.current = null; cancelOperation(); locked.current = false; setState("idle"); };
  useEffect(() => () => { generation.current++; capture.current?.finish(true); capture.current = null; cancelOperation(); }, [projectId, sessionId]);
  useEffect(() => { if (disabled) cancel(); }, [disabled]);
  async function start() {
    if (locked.current || disabled) return;
    locked.current = true;
    const current = ++generation.current;
    const key = composerDraftKey(projectId, sessionId || undefined);
    const revision = composerDraftRevision(key);
    setError(""); setState("opening");
    try {
      const contributions = await window.modera.composer.list(projectId);
      const contribution = contributions.find(item => item.id === descriptor.audioInput!.contributionId);
      if (!contribution?.audioInput || contribution.id.slice(0, descriptor.owner.length + 1) !== descriptor.owner + ".") throw new Error("Audio contribution unavailable");
      if (generation.current !== current) return;
      stop.current = () => { void finish(); };
      const recording = await captureAudio(contribution.audioInput.maxDurationSeconds, () => stop.current());
      if (generation.current !== current) { recording.finish(true); return; }
      capture.current = recording; setState("recording");
      async function finish() {
        const recording = capture.current;
        if (!recording || generation.current !== current) return;
        capture.current = null;
        try {
          const base64 = recording.finish(); setState("transcribing");
          const requestId = crypto.randomUUID(); operation.current = requestId;
          const edits = await window.modera.composer.call({ projectId, requestId, ...(sessionId ? { sessionId } : {}), id: contribution!.id, operation: "execute", request: { locale: i18n.language, query: "", audio: { mimeType: "audio/wav", base64 } } }) as readonly ComposerEdit[];
          if (generation.current !== current) return;
          const text = edits.filter((edit): edit is Extract<ComposerEdit, { type: "insertText" }> => edit.type === "insertText").map(edit => edit.text).join("\n");
          if (!text.trim()) throw new Error(zh ? "没有识别到语音" : "No speech detected");
          const draft = readComposerDraft(key);
          if (draft.input.length + text.length > 1000000 || !updateComposerDraft(key, { input: draft.input + (draft.input ? "\n" : "") + text }, revision)) throw new Error("Draft unavailable");
        } catch (cause) { if (generation.current === current) setError(String(cause)); }
        finally { if (generation.current === current) { operation.current = null; locked.current = false; setState("idle"); } }
      }
    } catch (cause) { if (generation.current === current) { locked.current = false; setError(String(cause)); setState("idle"); } }
  }
  const pending = busy || data?.preparing || state === "opening" || state === "transcribing";
  const preparing = busy || data?.preparing;
  const failure = !pending ? error || backendError || data?.error || "" : "";
  const progress = preparing ? data?.progress : undefined;
  const percent = progress?.completed !== undefined && progress.total !== undefined ? Math.min(100, Math.floor(progress.completed / progress.total * 100)) : undefined;
  const phase = progress?.label ?? (preparing ? (zh ? "准备语音输入" : "Preparing voice input") : state === "transcribing" ? (zh ? "识别中" : "Transcribing") : (zh ? "正在打开麦克风" : "Opening microphone"));
  const label = pending ? `${phase}${percent === undefined ? "" : ` ${percent}%`}` : state === "recording" ? (zh ? "停止录音" : "Stop recording") : ready ? (zh ? "语音输入" : "Voice input") : failure ? (zh ? "重试语音准备" : "Retry voice preparation") : (zh ? "准备语音输入" : "Prepare voice input");
  const formatBytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
  const detail = progress?.completed === undefined ? undefined : `${formatBytes(progress.completed)}${progress.total === undefined ? "" : ` / ${formatBytes(progress.total)}`}`;
  const failureLabel = !ready && data?.progress?.label ? `${data.progress.label}${zh ? "失败" : " failed"}` : (zh ? "语音输入失败" : "Voice input failed");
  const retry = () => { setError(""); setDismissedError(""); if (ready) void start(); else if (descriptor.audioInput?.prepareAction) void act(descriptor.audioInput.prepareAction); };
  return <div className="plugin-audio-input">
    <button ref={button} type="button" title={label} aria-label={label} aria-pressed={state === "recording"} data-failed={!!failure} disabled={disabled || !!pending || (!view && !backendError) || (!ready && !descriptor.audioInput?.prepareAction)} onClick={() => state === "recording" ? stop.current() : retry()}>
      {pending && percent !== undefined ? <span className="plugin-audio-progress" role="progressbar" aria-label={phase} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} style={{ "--audio-progress": `${percent * 3.6}deg` } as CSSProperties}><span>{percent}%</span></span>
        : pending ? <LoaderCircle size={18} className="plugin-audio-spinner" /> : state === "recording" ? <Square size={18} /> : ready ? <Mic size={18} /> : failure ? <CircleAlert size={18} /> : <Download size={18} />}
    </button>
    {state !== "idle" && <button type="button" title={zh ? "取消" : "Cancel"} aria-label={zh ? "取消录音" : "Cancel recording"} onClick={cancel}><X size={16} /></button>}
    {(pending || (failure && failure !== dismissedError)) && <PluginAudioFeedback anchor={button.current} label={failure ? failureLabel : label}
      {...(detail === undefined ? {} : { detail })} {...(percent === undefined ? {} : { percent })} {...(failure ? { error: failure } : {})}
      zh={zh} onRetry={retry} onDismiss={() => setDismissedError(failure)} />}
  </div>;
}
