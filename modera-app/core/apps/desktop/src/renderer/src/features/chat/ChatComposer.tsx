import { useEffect, useRef, useState } from "react";
import { ArrowUp, Square, Pause, Play, Paperclip, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelProfile, ModelSelection } from "@modera/contracts";
import { ModelMenu } from "./ModelMenu";
import { ContextUsage } from "./ContextUsage";
import { modelAvailable } from "./model-availability";

interface Props {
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
  const { t } = useTranslation("core");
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
  async function attach(files?: FileList) {
    if (attachmentsDisabled || uploadPending.current || pending) return;
    uploadPending.current = true;
    setUploading(true);
    try {
      if (
        files &&
        (files.length + attachments.length > 8 ||
          Array.from(files).some((file) => file.size > 25 * 1024 * 1024))
      )
        throw new Error(t("attachments.limit"));
      const added = files
        ? await window.modera.attachments.upload(
            await Promise.all(
              Array.from(files).map(async (file) => ({
                name: file.name,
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
    } catch (error) {
      if (mounted.current) onAttachmentError?.(String(error));
    } finally {
      uploadPending.current = false;
      if (mounted.current) setUploading(false);
    }
  }
  return (
    <div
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
              {file.name} · {Math.ceil(file.size / 1024)} KB
              <button
                type="button"
                aria-label={t("attachments.remove", { name: file.name })}
                disabled={pending || uploading}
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
      <textarea
        value={input}
        aria-label={t("conversation.inputLabel")}
        placeholder={t(
          profiles.length
            ? "conversation.inputPlaceholder"
            : "conversation.noModel",
        )}
        onChange={(event) => onInput(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            if (!uploading) onSend();
          }
        }}
      />
      <div className="composer-toolbar">
        <div className="composer-controls">
          <button
            type="button"
            aria-label={t("attachments.add")}
            title={t("attachments.help")}
            disabled={attachmentsDisabled || pending || uploading}
            onClick={() => void attach()}
          >
            <Paperclip size={16} />
            {uploading ? "…" : null}
          </button>
          {running && !external && onPause && (
            <button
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
            </button>
          )}
          {running && (input.trim() || attachments.length > 0) && (
            <button
              type="button"
              className="send-button"
              disabled={pending || uploading}
              onClick={onSend}
              title={t("conversation.queueInput")}
              aria-label={t("conversation.queueInput")}
            >
              <ArrowUp size={17} />
            </button>
          )}
          <ModelMenu
            profiles={profiles}
            selection={selection}
            disabled={running || pending}
            onChange={onSelection}
            onSettings={onSettings}
          />
          <ContextUsage context={context} compacting={compacting} />
          <button
            className="send-button"
            type="button"
            title={t(running ? "conversation.stop" : "conversation.send")}
            aria-label={t(running ? "conversation.stop" : "conversation.send")}
            disabled={
              !running &&
              (pending ||
                uploading ||
                (!input.trim() && !attachments.length) ||
                !modelAvailable(profiles, selection))
            }
            onClick={running ? onCancel : onSend}
          >
            {running ? <Square size={14} /> : <ArrowUp size={17} />}
          </button>
        </div>
      </div>
    </div>
  );
}
