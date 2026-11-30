import type { AutomationOverviewEntry } from "@yomni/contracts";
import type {
  PluginContext,
  PluginService,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import type { ScheduledJob, ScheduleStore } from "./store";

export const SCHEDULER_OVERVIEW = "yomni.scheduler.automations.overview";
const READ = "yomni.scheduler.automations.read";
type Latest = NonNullable<AutomationOverviewEntry["latest"]>;
const outcomes = new Map<string, Latest["status"]>([
  ["completed", "succeeded"],
  ["failed", "failed"],
  ["dispatch failed", "failed"],
  ["cancelled", "cancelled"],
  ["interrupted", "interrupted"],
]);

function timestamp(value?: number): string | undefined {
  const date = new Date(value ?? NaN);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function latestResult(job: ScheduledJob): Latest | undefined {
  const history = [...job.history].reverse();
  if (job.uncertain) {
    const attempt = history.find(({ outcome }) => outcome === "started");
    const at = timestamp(attempt?.startedAt ?? attempt?.at);
    if (at) return { status: "needs-review", at };
  }
  for (const entry of history) {
    const status = outcomes.get(entry.outcome);
    const at = timestamp(entry.finishedAt ?? entry.at);
    if (status && at) return { status, at };
  }
}

async function conversationTitles(
  host: Pick<PluginContext, "services">,
  jobs: readonly ScheduledJob[],
  context: ServiceCallContext,
): Promise<ReadonlyMap<string, string>> {
  const ids = new Set(jobs.map((job) => job.target.sessionId).filter(Boolean));
  const query = host.services?.workflowQuery;
  if (!query || !ids.size) return new Map();
  try {
    const conversations = await conversationWorkflowClient(
      { query },
      {
        ...(context.projectId ? { projectId: context.projectId } : {}),
        ...(context.sessionId ? { sessionId: context.sessionId } : {}),
        signal: context.signal,
      },
    ).catalog();
    return new Map(
      conversations
        .filter(
          ({ id, projectId }) => ids.has(id) && projectId === context.projectId,
        )
        .map(({ id, title }) => [id, title]),
    );
  } catch {
    context.signal.throwIfAborted();
    return new Map();
  }
}

export function schedulerOverviewService(
  host: Pick<PluginContext, "services" | "pluginId">,
  store: Pick<ScheduleStore, "list">,
): PluginService {
  return {
    contract: SCHEDULER_OVERVIEW,
    apiVersion: 1,
    methods: {
      list: {
        requiredPermissions: [READ],
        async call(
          input,
          context,
        ): Promise<readonly AutomationOverviewEntry[]> {
          assertServiceCallPermissions(context, [READ], { readOnly: true });
          if (
            !input ||
            typeof input !== "object" ||
            Array.isArray(input) ||
            Object.keys(input).length
          )
            throw new Error(
              "Pass an empty object to list scheduled messages in the current scope",
            );
          const jobs = (await store.list()).filter(
            (job) =>
              job.chatMessage &&
              job.target.projectId === context.projectId &&
              (!context.sessionId ||
                job.target.sessionId === context.sessionId),
          );
          const titles = await conversationTitles(host, jobs, context);
          context.signal.throwIfAborted();
          return jobs.map((job) => {
            const { projectId, sessionId } = job.target;
            const next =
              job.status === "active" && !job.uncertain
                ? timestamp(job.nextAt)
                : undefined;
            const latest = latestResult(job);
            const conversationTitle = titles.get(sessionId);
            return {
              id: job.id,
              title: job.title,
              ...(projectId ? { projectId } : {}),
              trigger: { kind: "schedule" },
              target: sessionId
                ? {
                    kind: "conversation",
                    sessionId,
                    ...(conversationTitle ? { title: conversationTitle } : {}),
                  }
                : { kind: "new-conversation" },
              ...(latest ? { latest } : {}),
              next: next ? { kind: "scheduled", at: next } : { kind: "none" },
              state:
                job.uncertain || job.status === "error"
                  ? "unavailable"
                  : job.status === "paused" || job.status === "completed"
                    ? job.status
                    : "active",
              manage: {
                owner: host.pluginId,
                workbenchId: "yomni.scheduler.workbench",
                resource: job.id,
              },
            } satisfies AutomationOverviewEntry;
          });
        },
      },
    },
  };
}
