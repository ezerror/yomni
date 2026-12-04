import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AutomationOverviewEntry } from "@yomni/contracts";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import {
  Button,
  CollectionState,
  CollectionTable,
  DialogNotice,
  IconButton,
  ManagementWorkspace,
  type CollectionColumn,
} from "@yomni/ui";
import { ArrowUpRight, RefreshCw } from "@yomni/ui/icons";
import {
  automationOverviewRows,
  readAutomationOverview,
  type AutomationOverviewSnapshot,
} from "./automation-overview-data";
import css from "./automation-overview.css?raw";

const outcomes: Record<
  NonNullable<AutomationOverviewEntry["latest"]>["status"],
  string
> = {
  succeeded: "automationOverview.succeeded",
  failed: "automationOverview.failed",
  cancelled: "automationOverview.cancelled",
  interrupted: "automationOverview.interrupted",
  "needs-review": "automationOverview.needsReview",
  skipped: "automationOverview.skipped",
  running: "automationOverview.running",
  queued: "automationOverview.queued",
};

const states: Record<
  Exclude<AutomationOverviewEntry["state"], "active">,
  string
> = {
  paused: "automationOverview.paused",
  completed: "automationOverview.completed",
  unavailable: "automationOverview.unavailable",
};

export function AutomationOverview({
  projectId,
  projectSelector,
  conversationTitles,
  onOpenConversation,
  onManage,
}: {
  projectId?: string | undefined;
  projectSelector?: ReactNode;
  conversationTitles: ReadonlyMap<string, string>;
  onOpenConversation(sessionId: string): Promise<boolean>;
  onManage(entry: AutomationOverviewEntry): Promise<boolean>;
}) {
  const { t, i18n } = useTranslation("core");
  const transport = useApplicationPlatform().services;
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{
    projectId: string | undefined;
    snapshot: AutomationOverviewSnapshot;
  }>();
  const [pending, setPending] = useState(true);
  const [failure, setFailure] = useState<{
    projectId: string | undefined;
    message: string;
  }>();
  const snapshot =
    loaded?.projectId === projectId ? loaded?.snapshot : undefined;
  const loading = pending || !snapshot;
  const actionError =
    failure?.projectId === projectId ? failure?.message : undefined;

  useEffect(() => {
    const controller = new AbortController();
    setPending(true);
    void readAutomationOverview(transport, projectId, controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return;
        setLoaded({ projectId, snapshot: value });
        setPending(false);
      },
      () => {
        if (controller.signal.aborted) return;
        setLoaded({
          projectId,
          snapshot: {
            entries: [],
            unavailable: ["schedulerAutomations", "workflowAutomations"],
          },
        });
        setPending(false);
      },
    );
    return () => controller.abort();
  }, [projectId, refresh, transport]);

  const rows = useMemo(
    () => automationOverviewRows(snapshot?.entries ?? [], i18n.language),
    [snapshot, i18n.language],
  );
  const dateFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
    [i18n.language],
  );
  const date = (value: string) => {
    const time = Date.parse(value);
    return Number.isFinite(time) ? (
      <time dateTime={value}>{dateFormat.format(time)}</time>
    ) : null;
  };
  const navigate = async (action: () => Promise<boolean>, failure: string) => {
    setFailure(undefined);
    try {
      if (await action()) return;
    } catch {
      // The page owns a scoped, localized failure message.
    }
    setFailure({ projectId, message: failure });
  };

  const title = t("automationOverview.title");
  const refreshLabel = t("automationOverview.refresh");
  const unavailable = snapshot?.unavailable ?? [];
  const columns: readonly CollectionColumn<AutomationOverviewEntry>[] = [
    {
      key: "trigger",
      header: t("automationOverview.trigger"),
      render: ({ title, trigger, state }) => (
        <>
          <strong>{title}</strong>
          <small>
            {trigger.kind === "schedule"
              ? t("automationOverview.scheduledMessage")
              : [
                  t("automationOverview.mcpEvent"),
                  trigger.event,
                  trigger.source,
                ]
                  .filter(Boolean)
                  .join(" · ")}
            {state !== "active" && " · " + t(states[state])}
          </small>
        </>
      ),
    },
    {
      key: "target",
      header: t("automationOverview.target"),
      width: "24%",
      render: ({ target }) => {
        if (target.kind === "new-conversation")
          return t("automationOverview.newConversation");
        if (target.kind === "workflow-run")
          return t("automationOverview.workflowRun");
        return (
          <Button
            className="automation-overview-target"
            size="small"
            variant="quiet"
            onClick={() =>
              void navigate(
                () => onOpenConversation(target.sessionId),
                t("automationOverview.targetUnavailable"),
              )
            }
          >
            {target.title?.trim() ||
              conversationTitles.get(target.sessionId) ||
              t("automationOverview.openConversation")}
          </Button>
        );
      },
    },
    {
      key: "latest",
      header: t("automationOverview.latest"),
      width: "20%",
      render: ({ latest }) =>
        latest ? (
          <>
            {t(outcomes[latest.status])}
            <small>{date(latest.at)}</small>
          </>
        ) : (
          t("automationOverview.noRun")
        ),
    },
    {
      key: "next",
      header: t("automationOverview.next"),
      width: "20%",
      render: ({ next }) => {
        if (next.kind === "on-event")
          return t("automationOverview.waitingForEvent");
        if (next.kind === "scheduled") return date(next.at) ?? "—";
        return "—";
      },
    },
    {
      key: "manage",
      header: (
        <span className="automation-overview-sr-only">
          {t("automationOverview.actions")}
        </span>
      ),
      width: "40px",
      render: (entry) => {
        const label = t("automationOverview.manage", { title: entry.title });
        return (
          <IconButton
            aria-label={label}
            title={label}
            size="icon"
            variant="quiet"
            onClick={() =>
              void navigate(
                () => onManage(entry),
                t("automationOverview.managementUnavailable"),
              )
            }
          >
            <ArrowUpRight size={15} />
          </IconButton>
        );
      },
    },
  ];

  return (
    <ManagementWorkspace
      title={title}
      variant="collection"
      className="automation-overview"
      actions={
        <>
          {projectSelector}
          <IconButton
            aria-label={refreshLabel}
            title={refreshLabel}
            size="icon"
            variant="quiet"
            disabled={loading}
            aria-busy={pending || undefined}
            onClick={() => {
              setFailure(undefined);
              setRefresh((value) => value + 1);
            }}
          >
            <RefreshCw size={15} />
          </IconButton>
        </>
      }
    >
      <style>{css}</style>
      {actionError && <DialogNotice tone="error">{actionError}</DialogNotice>}
      {unavailable.length === 1 && (
        <DialogNotice tone="warning">
          {t(
            unavailable[0] === "schedulerAutomations"
              ? "automationOverview.schedulerUnavailable"
              : "automationOverview.workflowUnavailable",
          )}
        </DialogNotice>
      )}
      {!snapshot ? (
        <CollectionState busy title={t("automationOverview.loading")} />
      ) : unavailable.length === 2 ? (
        <CollectionState
          error
          title={t("automationOverview.sourcesUnavailable")}
        />
      ) : !rows.length ? (
        <CollectionState title={t("automationOverview.empty")} />
      ) : (
        <div aria-busy={loading}>
          <CollectionTable
            columns={columns}
            items={rows}
            label={title}
            rowKey={(entry) => JSON.stringify([entry.manage.owner, entry.id])}
          />
        </div>
      )}
    </ManagementWorkspace>
  );
}
