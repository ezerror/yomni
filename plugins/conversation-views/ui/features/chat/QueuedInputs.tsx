import { applicationServices } from "@yomni/plugin-sdk/application-clients";
import { domainProjectId } from "../../app/project-scope";
import type { ConversationWorkflowSnapshot as Conversation } from "@yomni/contracts/conversation-workflow";
import { Tooltip } from "@yomni/ui/tooltip";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { Menu } from "@yomni/ui/menu";
import { CornerDownRight, Trash2 } from "@yomni/ui/icons";
import { FileTypeIcon } from "@yomni/ui/files";
import {
  unwrapHostResult,
  type ChatMessage,
  type ModelSelection,
  type RunId,
} from "@yomni/contracts";
import { AttachmentThumbnail } from "@yomni/ui-runtime";
import { AttachmentImagePreview } from "@yomni/ui-runtime";
import { runApi } from "../../app/run-api";
import { conversationApi } from "../../app/conversation-api";
import { queueManagementErrorKey } from "./queue-management-error";

type Change = import("@yomni/contracts/run-state").RunQueueChange;

export function QueuedInputs({
  conversation,
  onRefresh,
  onRestore,
  onRestoreQueue,
  selection,
  retryUnavailable = false,
  running,
  runId,
  steerAvailable,
}: {
  onRestoreQueue: (messages: readonly ChatMessage[]) => void;
  selection: ModelSelection;
  retryUnavailable?: boolean;
  running: boolean;
  runId: RunId | null;
  steerAvailable: boolean;
  conversation: Conversation;
  onRefresh: () => Promise<void>;
  onRestore: (message: ChatMessage) => void;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const queueError = (cause: unknown) => {
    const key = queueManagementErrorKey(cause);
    return key ? t(key) : String(cause);
  };
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [interrupting, setInterrupting] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [clearing, setClearing] = useState<readonly string[] | null>(null);
  const [previewImage, setPreviewImage] = useState<
    import("@yomni/contracts").Attachment | null
  >(null);
  const items = conversation.pendingInputs ?? [];
  const orphaned = editing && !items.some((item) => item.id === editing.id);
  async function interrupt(messageId: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setInterrupting(true);
    setError("");
    try {
      await runApi.interruptWithQueued({
        sessionId: conversation.id,
        projectId: conversation.projectId,
        selection,
        messageId,
      });
      await onRefresh();
    } catch (cause) {
      setError(String(cause));
      await onRefresh().catch(() => undefined);
    } finally {
      busyRef.current = false;
      setBusy(false);
      setInterrupting(false);
    }
  }
  async function steer(messageId: string) {
    if (busyRef.current || !runId) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await runApi.steerQueued({
        runId,
        sessionId: conversation.id,
        projectId: conversation.projectId,
        messageId,
      });
      await onRefresh();
    } catch (cause) {
      setError(String(cause));
      await onRefresh().catch(() => undefined);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function moveToDraft() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    let copied = false;
    try {
      const latest = await conversationApi.get(conversation.id);
      if (!latest || latest.projectId !== conversation.projectId)
        throw new Error("Conversation unavailable");
      const messages = latest.pendingInputs ?? [];
      if (!messages.length) {
        await onRefresh();
        return;
      }
      onRestoreQueue(messages);
      copied = true;
      await applicationServices().conversations.clearQueuedInputs(
        conversation.id,
        domainProjectId(conversation.projectId),
        messages.map((item) => item.id),
        messages.map((item) => item.content),
      );
      await onRefresh();
    } catch (cause) {
      setError(
        `${copied ? t("queue.copiedButNotCleared") + " " : ""}${queueError(cause)}`,
      );
      await onRefresh().catch(() => undefined);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function clearQueue() {
    if (busyRef.current || !clearing) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await applicationServices().conversations.clearQueuedInputs(
        conversation.id,
        domainProjectId(conversation.projectId),
        clearing,
      );
      setClearing(null);
      await onRefresh();
    } catch (cause) {
      setError(queueError(cause));
      setClearing(null);
      // A stale confirmation must reload the queue before the user can retry.
      await onRefresh().catch(() => undefined);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function retry() {
    if (busyRef.current || retryUnavailable) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await runApi.retryQueued({
        projectId: conversation.projectId,
        sessionId: conversation.id,
        selection,
      });
      await onRefresh();
    } catch (cause) {
      setError(String(cause));
      await onRefresh().catch(() => undefined);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function change(id: string, value: Change) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await applicationServices().conversations.changeQueuedInput(
        conversation.id,
        domainProjectId(conversation.projectId),
        id,
        value,
      );
      setEditing(null);
      await onRefresh();
    } catch (cause) {
      setError(queueError(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  if (!items.length && !editing) return <></>;
  return (
    <section
      className={`queued-inputs waiting${running ? " queued-inputs-active" : ""}`}
      aria-label={t("conversation.queuedInput")}
      aria-busy={busy}
    >
      <header className="queued-inputs-header">
        <strong>{t("conversation.queuedInput")}</strong>
        <div className="queued-inputs-header-actions">
          {interrupting && <p role="status">{t("queue.interrupting")}</p>}
          {!!items.length && !running && retryUnavailable && (
            <p role="status">{t("queue.chooseModel")}</p>
          )}
          {!!items.length && !running && (
            <Button
              size="sm"
              variant="quiet"
              disabled={busy || editing !== null || retryUnavailable}
              onClick={() => void retry()}
            >
              {t("queue.retryNext")}
            </Button>
          )}
          {!!items.length && !running && (
            <Button
              size="sm"
              variant="quiet"
              disabled={busy || editing !== null}
              onClick={() => setClearing(items.map((item) => item.id))}
            >
              {t("queue.clear")}
            </Button>
          )}
          {!!items.length && !running && (
            <Button
              size="sm"
              variant="quiet"
              disabled={busy || editing !== null}
              onClick={() => void moveToDraft()}
            >
              {t("queue.moveAllToDraft")}
            </Button>
          )}
        </div>
      </header>
      {clearing && (
        <div role="group" aria-label={t("queue.clearConfirm")}>
          <p>{t("queue.clearConfirm")}</p>
          <Button
            size="sm"
            variant="primary"
            disabled={busy || running}
            onClick={() => void clearQueue()}
          >
            {t("queue.confirmClear")}
          </Button>
          <Button
            size="sm"
            variant="quiet"
            disabled={busy}
            onClick={() => setClearing(null)}
          >
            {t("queue.cancel")}
          </Button>
        </div>
      )}
      <ol>
        {items.map((message, index) => {
          const files = message.attachments ?? [];
          const images = files.filter((file) =>
            file.mimeType.startsWith("image/"),
          );
          return (
            <li key={message.id}>
              <div className="queued-input-row">
                <CornerDownRight size={15} aria-hidden="true" />
                {files[0] && (
                  <span className="queued-input-preview">
                    {images[0] ? (
                      <button
                        type="button"
                        aria-label={t("attachments.openImage", {
                          name: images[0].name,
                        })}
                        onClick={() => setPreviewImage(images[0]!)}
                      >
                        <AttachmentThumbnail file={images[0]} />
                      </button>
                    ) : (
                      <FileTypeIcon path={files[0]?.name ?? ""} />
                    )}
                  </span>
                )}
                <p className="queued-input-content">
                  {message.content ||
                    (images.length
                      ? t("queue.imageCount", { count: images.length })
                      : files.map((file) => file.name).join(", "))}
                </p>
                {message.queueTiming === "steer" && (
                  <span className="queued-input-steer" role="status">
                    {t("queue.steering")}
                  </span>
                )}
                <div className="queued-input-actions">
                  {running &&
                    steerAvailable &&
                    message.queueTiming !== "steer" && (
                      <Button
                        size="sm"
                        variant="quiet"
                        disabled={busy || editing !== null}
                        onClick={() => void steer(message.id)}
                      >
                        {t("conversation.steerInput")}
                      </Button>
                    )}
                  <Tooltip content={t("queue.remove")}>
                    <button
                      className="queued-input-icon"
                      type="button"
                      aria-label={t("queue.remove")}
                      disabled={busy || editing !== null}
                      onClick={() => void change(message.id, { remove: true })}
                    >
                      <Trash2 size={15} />
                    </button>
                  </Tooltip>
                  <Menu
                    label={t("conversation.moreActions")}
                    items={[
                      ...(running
                        ? [
                            {
                              label: t("queue.interruptNow"),
                              disabled: busy || editing !== null,
                              onSelect: () => void interrupt(message.id),
                            },
                          ]
                        : []),
                      {
                        label: t("queue.edit"),
                        disabled: busy || editing !== null,
                        onSelect: () => {
                          setEditing(message);
                          setText(message.content);
                          setError("");
                        },
                      },
                      {
                        label: t("queue.up"),
                        disabled: busy || editing !== null || index === 0,
                        onSelect: () => void change(message.id, { move: "up" }),
                      },
                      {
                        label: t("queue.down"),
                        disabled:
                          busy ||
                          editing !== null ||
                          index === items.length - 1,
                        onSelect: () =>
                          void change(message.id, { move: "down" }),
                      },
                    ]}
                  >
                    <span />
                  </Menu>
                </div>
              </div>
              {message.queueFailure && (
                <p className="queued-input-failure" role="status">
                  {t("queue.startFailed")}: {message.queueFailure.message}
                </p>
              )}
              {editing?.id === message.id ? (
                <>
                  <textarea
                    aria-label={t("queue.edit")}
                    value={text}
                    disabled={busy}
                    onChange={(event) => setText(event.target.value)}
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={
                      busy || (!text.trim() && !message.attachments?.length)
                    }
                    onClick={() => void change(message.id, { content: text })}
                  >
                    {t("queue.save")}
                  </Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={busy}
                    onClick={() => setEditing(null)}
                  >
                    {t("queue.cancel")}
                  </Button>
                </>
              ) : null}
            </li>
          );
        })}
      </ol>
      {orphaned && (
        <div className="queued-input-orphan">
          <p role="status">{t("queue.consumedWhileEditing")}</p>
          <textarea
            aria-label={t("queue.edit")}
            value={text}
            disabled={busy}
            onChange={(event) => setText(event.target.value)}
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              onRestore({ ...editing, content: text });
              setEditing(null);
              setError("");
            }}
          >
            {t("queue.restoreDraft")}
          </Button>
          <Button
            size="sm"
            variant="quiet"
            disabled={busy}
            onClick={() => {
              setEditing(null);
              setError("");
            }}
          >
            {t("queue.cancel")}
          </Button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <AttachmentImagePreview
        file={previewImage}
        onClose={() => setPreviewImage(null)}
      />
    </section>
  );
}
