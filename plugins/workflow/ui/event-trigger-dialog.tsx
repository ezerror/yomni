import React, { useEffect, useState } from "react";
import { Button, Dialog, DialogNotice, Select, Textarea } from "@yomni/ui";
import type {
  ConnectorEventSource,
  ConnectorEventType,
  PluginSurfaceSnapshot,
} from "@yomni/contracts";
import type {
  WorkflowEventReceipt,
  WorkflowEventTrigger,
} from "../src/event-inbox";
import { workflowText } from "./i18n";

export interface WorkflowEventData {
  eventSources?: readonly ConnectorEventSource[];
  eventCatalog?: { connectorId: string; types: readonly ConnectorEventType[] };
  eventTriggers?: readonly WorkflowEventTrigger[];
  eventReceipts?: readonly (Omit<WorkflowEventReceipt, "event"> & {
    eventId: string;
    name: string;
  })[];
}

export function WorkflowEventDialog({
  workflowId,
  data,
  locale,
  busy,
  close,
  act,
  openRun,
}: {
  workflowId: string;
  data: WorkflowEventData | undefined;
  locale: string;
  busy: boolean;
  close(): void;
  openRun(flowId: string): void;
  act(
    id: string,
    value: Record<string, unknown>,
  ): Promise<PluginSurfaceSnapshot | undefined>;
}) {
  const t = workflowText(locale);
  const trigger = data?.eventTriggers?.find(
    (item) => item.workflowId === workflowId,
  );
  const [connectorId, setConnector] = useState(trigger?.connectorId ?? "");
  const [name, setName] = useState(trigger?.name ?? "");
  const [filter, setFilter] = useState(() =>
    JSON.stringify(trigger?.arguments ?? {}, null, 2),
  );
  const [error, setError] = useState("");
  const [sourceError, setSourceError] = useState(false);
  const select = async (id: string) => {
    setConnector(id);
    setSourceError(false);
    if (!(await act("eventCatalog", { workflowId, connectorId: id })))
      setSourceError(true);
  };
  useEffect(() => {
    if (connectorId && data?.eventSources?.some(({ id }) => id === connectorId))
      void select(connectorId);
  }, []);
  const names =
    data?.eventCatalog?.connectorId === connectorId
      ? (data.eventCatalog?.types ?? [])
      : [];
  const save = async () => {
    setError("");
    let argumentsValue: unknown;
    try {
      argumentsValue = JSON.parse(filter.trim() || "{}");
      if (
        !argumentsValue ||
        typeof argumentsValue !== "object" ||
        Array.isArray(argumentsValue)
      )
        throw new Error();
    } catch {
      setError(
        t(
          "Enter the event filter as a JSON object.",
          "请用 JSON 对象填写事件筛选条件。",
        ),
      );
      return;
    }
    if (
      await act("eventConfigure", {
        workflowId,
        connectorId,
        name,
        arguments: argumentsValue,
      })
    )
      close();
    else
      setError(
        t(
          "Check the connector, event type and filter values before saving.",
          "请检查连接器、事件类型和筛选条件后再保存。",
        ),
      );
  };
  const status = trigger
    ? {
        waiting: t("Connecting", "正在连接"),
        active: t("Listening", "正在监听"),
        paused: t("Paused", "已暂停"),
        gap: t("Listening", "正在监听"),
        unavailable: t("Connector unavailable", "连接器不可用"),
      }[trigger.status]
    : undefined;
  const receiptStatus = {
    queued: t("Queued", "已排队"),
    running: t("Running", "正在执行"),
    completed: t("Completed", "已完成"),
    failed: t("Failed", "失败"),
    interrupted: t("Interrupted", "已中断"),
  };
  return (
    <Dialog
      open
      size="form"
      title={t("MCP event trigger", "MCP 事件触发")}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      footer={
        <>
          {trigger && (
            <Button
              variant="quiet"
              disabled={busy}
              onClick={async () => {
                if (await act("eventRemove", { workflowId })) close();
              }}
            >
              {t("Remove trigger", "移除触发器")}
            </Button>
          )}
          <Button
            disabled={busy || !names.some((item) => item.name === name)}
            onClick={() => void save()}
          >
            {t("Save", "保存")}
          </Button>
        </>
      }
    >
      <div className="yomni-wf-event-dialog">
        <Select
          label={t("Connector", "连接器")}
          value={connectorId}
          disabled={busy}
          placeholder={t("Choose an enabled connector", "选择已启用的连接器")}
          options={(data?.eventSources ?? []).map(({ id, name }) => ({
            value: id,
            label: name,
          }))}
          onValueChange={(id) => {
            setName("");
            void select(id);
          }}
        />
        <Select
          label={t("Event type", "事件类型")}
          value={name}
          disabled={busy || !names.length}
          placeholder={t("Choose a push event", "选择推送事件")}
          options={names.map((item) => ({
            value: item.name,
            label: item.name,
          }))}
          onValueChange={setName}
        />
        <Textarea
          label={t("Event filter (JSON)", "事件筛选条件（JSON）")}
          value={filter}
          rows={3}
          disabled={busy}
          onChange={(event) => setFilter(event.target.value)}
        />
        {!data?.eventSources?.length && (
          <DialogNotice>
            {t(
              "Enable an HTTP connector in this project to add an event trigger.",
              "请在此项目启用 HTTP 连接器后添加事件触发器。",
            )}
          </DialogNotice>
        )}
        {sourceError && (
          <DialogNotice tone="error">
            {t(
              "Could not discover events. Check the connector and retry.",
              "无法发现事件，请检查连接器并重试。",
            )}
          </DialogNotice>
        )}
        {error && <DialogNotice tone="error">{error}</DialogNotice>}
        {trigger?.replayGap && (
          <DialogNotice>
            {t("Some events could not be replayed.", "部分事件无法回放。")}
          </DialogNotice>
        )}
        {trigger && (
          <div className="yomni-wf-event-status">
            <span role="status">{status}</span>
            <Button
              size="small"
              variant="quiet"
              disabled={busy}
              onClick={() =>
                void act("eventPause", { workflowId, paused: !trigger.paused })
              }
            >
              {trigger.paused
                ? t("Resume listener", "恢复监听")
                : t("Pause listener", "暂停监听")}
            </Button>
          </div>
        )}
        {data?.eventReceipts
          ?.filter((item) => item.workflowId === workflowId)
          .slice()
          .reverse()
          .map((item) => (
            <div
              key={item.triggerId + ":" + item.eventId}
              className="yomni-wf-event-status"
            >
              {item.flowId ? (
                <Button
                  size="small"
                  variant="quiet"
                  onClick={() => openRun(item.flowId!)}
                >
                  {item.name} · {receiptStatus[item.status]}
                </Button>
              ) : (
                <span>
                  {item.name} · {receiptStatus[item.status]}
                </span>
              )}
              <time dateTime={item.receivedAt}>
                {new Date(item.receivedAt).toLocaleString(locale)}
              </time>
              {(item.status === "failed" || item.status === "interrupted") &&
                item.triggerId === trigger?.id && (
                  <Button
                    size="small"
                    variant="quiet"
                    disabled={busy}
                    onClick={() =>
                      void act("eventRetry", {
                        workflowId,
                        eventId: item.eventId,
                      })
                    }
                  >
                    {t("Retry", "重试")}
                  </Button>
                )}
            </div>
          ))}
      </div>
    </Dialog>
  );
}
