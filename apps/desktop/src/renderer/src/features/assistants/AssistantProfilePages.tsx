import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./assistant-memory-i18n";
import { modelEfforts } from "@anypal/model-catalog";
import { useTranslation } from "react-i18next";
import {
  unwrapHostResult,
  type AssistantSummary,
  type ConversationSummary,
  type AssistantTask,
  type ModelProfile,
  type SessionId,
} from "@anypal/contracts";
import {
  AssistantMemoryWorkspace,
  assistantMemoryLabels,
  type AssistantMemoryClient,
  type AssistantMemoryWorkspaceLabels,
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
  profiles,
  onOpenConversation,
}: {
  assistant: AssistantSummary;
  assistants: AssistantsController;
  profiles: readonly ModelProfile[];
  onOpenConversation?:
    | ((conversation: ConversationSummary) => void | Promise<void>)
    | undefined;
}) {
  const { t } = useTranslation("assistantMemory");
  const openConversation = useRef(onOpenConversation);
  openConversation.current = onOpenConversation;
  const api = useMemo<AssistantMemoryClient>(
    () => ({
      openConversation: async (sessionId) => {
        const summaries = unwrapHostResult(
          await window.pal.assistants.conversations(assistant.id),
        );
        const target = summaries.find((item) => item.id === sessionId);
        if (target) await openConversation.current?.(target);
      },
      deleteConversation: async (sessionId, forget) => {
        await window.pal.conversations.delete(sessionId as SessionId, forget);
      },
      request: async (operation, input) =>
        unwrapHostResult(
          await window.pal.assistants.memory.request(
            assistant.id,
            operation,
            input,
          ),
        ),
      subscribe: (listener) => window.pal.assistants.onChanged(listener),
    }),
    [assistant.id],
  );
  const labels = useMemo(
    () =>
      Object.fromEntries(
        Object.keys(assistantMemoryLabels).map((key) => [key, t(key)]),
      ) as AssistantMemoryWorkspaceLabels,
    [t],
  );
  const models = useMemo(
    () =>
      profiles
        .filter(
          (profile) =>
            profile.purpose !== "embedding" &&
            profile.connection?.kind !== "agent",
        )
        .flatMap((profile) =>
          profile.models.map((model) => ({
            label: `${profile.name} / ${model}`,
            selection: {
              profileId: profile.id,
              model,
              reasoningEffort:
                modelEfforts(profile, model)[0] ?? ("default" as const),
            },
          })),
        ),
    [profiles],
  );
  return (
    <AssistantMemoryWorkspace
      api={api}
      labels={labels}
      enabled={assistant.memoryEnabled}
      onEnabledChange={async (memoryEnabled) => {
        await assistants.update({ id: assistant.id, memoryEnabled });
      }}
      models={models}
    />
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
