import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatMessage, Conversation, DesktopApi, ModelSelection } from "@modera/contracts";

type Change = Parameters<DesktopApi["conversations"]["changeQueuedInput"]>[3];

export function QueuedInputs({ conversation, onRefresh, onRestore, onRestoreQueue, selection, running }: {
  onRestoreQueue: (messages: readonly ChatMessage[]) => void;
  selection: ModelSelection;
  running: boolean;
  conversation: Conversation;
  onRefresh: () => Promise<void>;
  onRestore: (message: ChatMessage) => void;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [interrupting, setInterrupting] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [clearing, setClearing] = useState<readonly string[] | null>(null);
  const items = conversation.pendingInputs ?? [];
  const orphaned = editing && !items.some(item => item.id === editing.id);
  async function interrupt(messageId: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setInterrupting(true);
    setError("");
    try {
      await window.modera.runs.interruptWithQueued({ sessionId: conversation.id, projectId: conversation.projectId, selection, messageId });
      await onRefresh();
    } catch (cause) {
      setError(String(cause));
      await onRefresh().catch(() => undefined);
    } finally { busyRef.current = false; setBusy(false); setInterrupting(false); }
  }
  async function moveToDraft() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    let copied = false;
    try {
      const latest = await window.modera.conversations.get(conversation.id);
      if (!latest || latest.projectId !== conversation.projectId) throw new Error("Conversation unavailable");
      const messages = latest.pendingInputs ?? [];
      if (!messages.length) { await onRefresh(); return; }
      onRestoreQueue(messages);
      copied = true;
      await window.modera.conversations.clearQueuedInputs(conversation.id, conversation.projectId, messages.map(item => item.id), messages.map(item => item.content));
      await onRefresh();
    } catch (cause) {
      setError(`${copied ? t("queue.copiedButNotCleared") + " " : ""}${String(cause)}`);
      await onRefresh().catch(() => undefined);
    } finally { busyRef.current = false; setBusy(false); }
  }
  async function clearQueue() {
    if (busyRef.current || !clearing) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await window.modera.conversations.clearQueuedInputs(conversation.id, conversation.projectId, clearing);
      setClearing(null);
      await onRefresh();
    } catch (cause) {
      setError(String(cause));
      setClearing(null);
      // A stale confirmation must reload the queue before the user can retry.
      await onRefresh().catch(() => undefined);
    }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function retry() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await window.modera.runs.retryQueued({ projectId: conversation.projectId, sessionId: conversation.id, selection });
      await onRefresh();
    } catch (cause) { setError(String(cause)); await onRefresh().catch(() => undefined); }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function change(id: string, value: Change) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await window.modera.conversations.changeQueuedInput(conversation.id, conversation.projectId, id, value);
      setEditing(null);
      await onRefresh();
    } catch (cause) {
      setError(String(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  if (!items.length && !editing) return <></>;
  return <section className="queued-inputs waiting" aria-label={t("conversation.queuedInput")} aria-busy={busy}>
    <strong>{t("conversation.queuedInput")}</strong>
    {interrupting && <p role="status">{t("queue.interrupting")}</p>}
    {!!items.length && !running && <button disabled={busy || editing !== null} onClick={() => void retry()}>{t("queue.retryNext")}</button>}
    {!!items.length && !running && <button disabled={busy || editing !== null} onClick={() => setClearing(items.map(item => item.id))}>{t("queue.clear")}</button>}
    {!!items.length && !running && <button disabled={busy || editing !== null} onClick={() => void moveToDraft()}>{t("queue.moveAllToDraft")}</button>}
    {clearing && <div role="group" aria-label={t("queue.clearConfirm")}>
      <p>{t("queue.clearConfirm")}</p>
      <button disabled={busy || running} onClick={() => void clearQueue()}>{t("queue.confirmClear")}</button>
      <button disabled={busy} onClick={() => setClearing(null)}>{t("queue.cancel")}</button>
    </div>}
    <ol>{items.map((message, index) => <li key={message.id}>
      <small>{t(message.queueTiming === "after-turn" ? "queue.afterTurn" : "queue.safeBoundary")}</small>
      {message.queueFailure && <p className="queued-input-failure" role="status">{t("queue.startFailed")}: {message.queueFailure.message}</p>}
      {editing?.id === message.id ? <>
        <textarea aria-label={t("queue.edit")} value={text} maxLength={100000} disabled={busy} onChange={event => setText(event.target.value)} />
        <button disabled={busy || (!text.trim() && !message.attachments?.length)} onClick={() => void change(message.id, { content: text })}>{t("queue.save")}</button>
        <button disabled={busy} onClick={() => setEditing(null)}>{t("queue.cancel")}</button>
      </> : <>
        <p className="queued-input-content">{message.content}</p>
        <div className="queued-input-actions">
          {running && <button disabled={busy || editing !== null} onClick={() => void interrupt(message.id)}>{t("queue.interruptNow")}</button>}
          <button disabled={busy || editing !== null} onClick={() => { setEditing(message); setText(message.content); setError(""); }}>{t("queue.edit")}</button>
          <button disabled={busy || editing !== null || index === 0} onClick={() => void change(message.id, { move: "up" })}>{t("queue.up")}</button>
          <button disabled={busy || editing !== null || index === items.length - 1} onClick={() => void change(message.id, { move: "down" })}>{t("queue.down")}</button>
          <button disabled={busy || editing !== null} onClick={() => void change(message.id, { remove: true })}>{t("queue.remove")}</button>
        </div>
      </>}
      {!!message.attachments?.length && <ul>{message.attachments.map(file => <li key={file.id}>{file.name} · {Math.ceil(file.size / 1024)} KB</li>)}</ul>}
    </li>)}</ol>
    {orphaned && <div className="queued-input-orphan">
      <p role="status">{t("queue.consumedWhileEditing")}</p>
      <textarea aria-label={t("queue.edit")} value={text} maxLength={100000} disabled={busy} onChange={event => setText(event.target.value)} />
      <button disabled={busy} onClick={() => { onRestore({ ...editing, content: text }); setEditing(null); setError(""); }}>{t("queue.restoreDraft")}</button>
      <button disabled={busy} onClick={() => { setEditing(null); setError(""); }}>{t("queue.cancel")}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
