import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  unwrapHostResult,
  type AssistantSummary,
  type AssistantMemoryRecord,
  type AssistantTask,
  type ModelProfile,
  type SessionId,
} from "@anypal/contracts";
import {
  AssistantMemoryEditor,
  AssistantProfileActions,
  AssistantTaskList,
  Button,
  Dialog,
  DialogNotice,
  Input,
  Select,
  Textarea,
} from "@anypal/ui";
import { Plus } from "@anypal/ui/icons";
import { readModelSelection, reconcileModel } from "../../app/useGlobalModel";
import { reportOperationError } from "../errors/operation-error-events";
import type { AssistantsController } from "./useAssistants";

export function AssistantMemoryPage({
  assistant,
  assistants,
}: {
  assistant: AssistantSummary;
  assistants: AssistantsController;
}) {
  const { t } = useTranslation("assistants");
  const [entries, setEntries] = useState<readonly AssistantMemoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  const currentId = useRef(assistant.id);
  currentId.current = assistant.id;
  const load = useCallback(async () => {
    const current = ++version.current;
    setLoading(true);
    setFailed(false);
    try {
      const value = await assistants.loadMemory(assistant.id);
      if (current === version.current) setEntries(value);
    } catch {
      if (current === version.current) setFailed(true);
    } finally {
      if (current === version.current) setLoading(false);
    }
  }, [assistant.id, assistants.loadMemory]);
  useEffect(() => {
    setEntries([]);
    void load();
    const stop = window.pal.assistants.onChanged(() => {
      void load();
    });
    return () => {
      version.current++;
      stop();
    };
  }, [load]);
  return (
    <>
      {failed && (
        <DialogNotice tone="error">
          <span>{t("memoryLoadFailed")}</span>
          <Button
            variant="quiet"
            size="small"
            onClick={() => {
              void load();
            }}
          >
            {t("retry")}
          </Button>
        </DialogNotice>
      )}
      <AssistantMemoryEditor
        resetKey={assistant.id}
        entries={entries}
        busy={assistants.busy || loading}
        onSave={async (input) => {
          const saved = await assistants.saveMemory(assistant.id, input);
          if (currentId.current !== assistant.id) return;
          version.current++;
          setLoading(false);
          setEntries((current) =>
            current.some((entry) => entry.id === saved.id)
              ? current.map((entry) => (entry.id === saved.id ? saved : entry))
              : [saved, ...current],
          );
        }}
        onDelete={async (id) => {
          await assistants.removeMemory(assistant.id, id);
          if (currentId.current !== assistant.id) return;
          version.current++;
          setLoading(false);
          setEntries((current) => current.filter((entry) => entry.id !== id));
        }}
        labels={{
          title: t("memory"),
          add: t("addMemory"),
          edit: t("editMemory"),
          remove: t("removeMemory"),
          text: t("memoryText"),
          kind: t("memoryKind"),
          empty: loading ? t("loading") : t("emptyMemory"),
          cancel: t("cancel"),
          save: t("save"),
          close: t("close"),
          saveFailed: t("memorySaveFailed"),
          deleteFailed: t("memoryDeleteFailed"),
          kinds: [
            { value: "fact", label: t("fact") },
            { value: "preference", label: t("preference") },
            { value: "note", label: t("note") },
          ],
        }}
      />
    </>
  );
}

export function useAssistantTaskList(assistantId: string | undefined) {
  const [items, setItems] = useState<readonly AssistantTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++version.current;
    if (!assistantId) {
      setItems([]);
      return;
    }
    setLoading(true);
    try {
      const value = unwrapHostResult(
        await window.pal.assistants.tasks(assistantId),
      );
      if (current === version.current) {
        setItems(value);
        setFailed(false);
      }
    } catch (cause) {
      if (current === version.current) {
        setFailed(true);
        console.warn("Assistant tasks unavailable", cause);
      }
    } finally {
      if (current === version.current) setLoading(false);
    }
  }, [assistantId]);
  useEffect(() => {
    setItems([]);
    setFailed(false);
    void refresh();
    const stop = window.pal.assistants.onChanged(() => {
      void refresh();
    });
    return () => {
      version.current++;
      stop();
    };
  }, [refresh]);
  return {
    items: items.filter((item) => item.assistantId === assistantId),
    loading,
    failed,
    refresh,
  };
}

export function AssistantTasksPage({
  assistant,
  profiles,
  tasks,
  originSessionId,
}: {
  assistant: AssistantSummary;
  profiles: readonly ModelProfile[];
  tasks: ReturnType<typeof useAssistantTaskList>;
  originSessionId?: SessionId | undefined;
}) {
  const { t, i18n } = useTranslation("assistants");
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [timing, setTiming] = useState("now");
  const [at, setAt] = useState("");
  const [interval, setInterval] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const formId = `assistant-task-form-${assistant.id}`;
  useEffect(() => {
    setCreating(false);
    setFailed(false);
  }, [assistant.id]);
  const create = async () => {
    if (busy || !title.trim() || !prompt.trim()) return;
    const selection =
      assistant.selection ?? reconcileModel(readModelSelection(), profiles);
    if (!selection.profileId || !selection.model) {
      setFailed(true);
      return;
    }
    const date = timing === "later" ? new Date(at) : undefined;
    const seconds = interval ? Number(interval) * 60 : undefined;
    if (
      (date && !Number.isFinite(date.getTime())) ||
      (seconds !== undefined &&
        (!Number.isSafeInteger(seconds) || seconds < 60))
    ) {
      setFailed(true);
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      const origin =
        originSessionId ??
        unwrapHostResult(await window.pal.assistants.open(assistant.id)).id;
      unwrapHostResult(
        await window.pal.assistants.startTask({
          assistantId: assistant.id,
          originSessionId: origin,
          title: title.trim(),
          prompt: prompt.trim(),
          selection,
          ...(date ? { at: date.toISOString() } : {}),
          ...(seconds ? { intervalSeconds: seconds } : {}),
        }),
      );
      setCreating(false);
      await tasks.refresh();
    } catch (cause) {
      setFailed(true);
      reportOperationError(cause);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="assistant-task-page">
      <AssistantProfileActions>
        <Button
          variant="quiet"
          size="small"
          onClick={() => {
            setTitle("");
            setPrompt("");
            setTiming("now");
            setAt("");
            setInterval("");
            setFailed(false);
            setCreating(true);
          }}
        >
          <Plus size={14} />
          {t("newTask")}
        </Button>
      </AssistantProfileActions>
      {tasks.failed && (
        <DialogNotice tone="error">
          <span>{t("tasksLoadFailed")}</span>
          <Button
            variant="quiet"
            size="small"
            onClick={() => {
              void tasks.refresh();
            }}
          >
            {t("retry")}
          </Button>
        </DialogNotice>
      )}
      <AssistantTaskList
        items={tasks.items.map((task) => ({
          id: task.id,
          title: task.title,
          status: t(`taskStatus_${task.status}`),
          detail: new Date(task.at ?? task.createdAt).toLocaleString(
            i18n.language,
          ),
          ...(task.result ? { result: task.result } : {}),
          stoppable: task.status === "queued" || task.status === "running",
        }))}
        busy={busy}
        onStop={(id) => {
          setBusy(true);
          void window.pal.assistants
            .cancelTask(id)
            .then(unwrapHostResult)
            .then(tasks.refresh)
            .catch(reportOperationError)
            .finally(() => setBusy(false));
        }}
        labels={{
          empty: tasks.loading ? t("loading") : t("noTasks"),
          stop: t("stopTask"),
          open: t("openTask"),
          result: t("viewResult"),
          hideResult: t("hideResult"),
        }}
      />
      <Dialog
        className="mu-assistant-dialog"
        open={creating}
        onOpenChange={(open) => {
          if (!busy) setCreating(open);
        }}
        title={t("newTask")}
        size="form"
        footer={
          <>
            <Button
              variant="quiet"
              size="small"
              disabled={busy}
              onClick={() => setCreating(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              form={formId}
              size="small"
              loading={busy}
              disabled={busy || !title.trim() || !prompt.trim()}
            >
              {t("startTask")}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          className="mu-assistant-settings-form"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <Input
            label={t("taskTitle")}
            value={title}
            onChange={setTitle}
            maxLength={160}
            required
            disabled={busy}
          />
          <Textarea
            label={t("taskPrompt")}
            value={prompt}
            onChange={(event) => setPrompt(event.currentTarget.value)}
            rows={5}
            required
            disabled={busy}
          />
          <Select
            label={t("taskTiming")}
            value={timing}
            onValueChange={setTiming}
            options={[
              { value: "now", label: t("taskNow") },
              { value: "later", label: t("taskLater") },
            ]}
            disabled={busy}
          />
          {timing === "later" && (
            <Input
              label={t("taskAt")}
              type="datetime-local"
              value={at}
              onChange={setAt}
              required
              disabled={busy}
            />
          )}
          <Input
            label={t("taskInterval")}
            type="number"
            min={1}
            step={1}
            value={interval}
            onChange={setInterval}
            disabled={busy}
          />
          {(timing === "later" || interval.trim()) && (
            <DialogNotice>{t("scheduledWhileOpen")}</DialogNotice>
          )}
          {failed && (
            <DialogNotice tone="error">{t("taskStartFailed")}</DialogNotice>
          )}
        </form>
      </Dialog>
    </div>
  );
}
