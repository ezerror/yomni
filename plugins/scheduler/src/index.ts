import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";
import { runSchedulingClient } from "@yomni/plugin-sdk/run-execution";

import { join } from "node:path";
import { declaredTools } from "@yomni/plugin-sdk/agent";
import { type PluginModule } from "@yomni/plugin-sdk";
import {
  ScheduleStore,
  dispatchDue,
  updateJob,
  recordCompletion,
  reconcileRuns,
  recoverJob,
} from "./store";
import { schedulerUi } from "./ui";
import { createSchedule } from "./editor";
import type { Recurrence } from "./recurrence";
import manifest from "../yomni-manifest.json";
import { ScheduledMessages, SCHEDULED_MESSAGES_SERVICE } from "./scheduled-messages";
import type { PluginPermissionDefinition } from "@yomni/contracts";
import { SCHEDULER_OVERVIEW, schedulerOverviewService } from "./automations-overview";

type DomainPluginContext = PluginContext & AgentPluginCapabilities;

let inFlight: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setInterval> | undefined;
export const deactivate = async () => {
  clearInterval(timer);
  await inFlight;
};

const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    const handle = host.services?.runScheduling;
    if (!handle)
      throw new Error(
        "Enable and connect the runs scheduling service before scheduling tasks",
      );
    const scheduling = runSchedulingClient(handle, { signal: host.signal });
    const store = new ScheduleStore(join(host.storagePath, "schedules.json"));
    await store.initialize();
    const messages = new ScheduledMessages(host, store, scheduling);
    const recover = (id: string | undefined, projectId: string | undefined) =>
      recoverJob(store, id, projectId, scheduling.inspect, (job) => messages.status(job, host.signal));
    let busy = false;
    let previous = JSON.stringify(await store.list());
    timer = setInterval(() => {
      if (busy || host.signal.aborted) return;
      busy = true;
      inFlight = (async () => {
        try {
          await reconcileRuns(store, scheduling.inspect, host.signal, (job, signal) => messages.status(job, signal));
          await dispatchDue(
            store,
            async (job) => {
              if (job.chatMessage) return messages.start(job, host.signal);
              if (!scheduling.prepare)
                throw new Error("Task conversation allocation unavailable");
              const target = await scheduling.prepare(
                job.target,
                job.title,
                job.newConversationEachRun === true,
                {
                  taskId: job.id,
                  workbenchId: "yomni.scheduler.workbench",
                  conversationMode: "native",
                },
              );
              await store.update((jobs) => {
                const current = jobs.find((item) => item.id === job.id);
                if (!current || current.status !== "dispatching")
                  throw new Error("Schedule changed before dispatch");
                current.target = target;
              });
              job.target = target;
              return scheduling.start(target, job.prompt, host.signal);
            },
            host.signal,
          );
        } catch (error) {
          if (!host.signal.aborted)
            console.warn("Schedule dispatch failed", error);
        } finally {
          try {
            const next = JSON.stringify(await store.list());
            if (next !== previous) {
              previous = next;
              host.invalidateUi?.();
            }
          } finally {
            busy = false;
          }
        }
      })().catch((error) => {
        if (!host.signal.aborted)
          console.warn("Schedule refresh failed", error);
      });
    }, 1000);
    timer.unref();
    host.signal.addEventListener("abort", () => clearInterval(timer), {
      once: true,
    });
    return {
      permissions: manifest.declarations.provides.permissions as PluginPermissionDefinition[],
      services: {
        [SCHEDULED_MESSAGES_SERVICE]: messages.service(),
        [SCHEDULER_OVERVIEW]: schedulerOverviewService(host, store),
      },
      renderers: schedulerUi(
        store,
        recover,
        scheduling,
      ),
      async runCompleted(event) {
        await recordCompletion(store, event);
        host.invalidateUi?.();
      },
      async sessionDeleted(event) {
        await store.update((jobs) => {
          for (let i = jobs.length - 1; i >= 0; i--)
            if (
              jobs[i]!.target.sessionId === event.sessionId &&
              jobs[i]!.target.projectId === event.projectId
            )
              jobs.splice(i, 1);
        });
        host.invalidateUi?.();
      },
      tools: declaredTools(manifest).map((definition) => ({
        definition,
        async execute(raw, context) {
          const input = raw as {
            action: string;
            id?: string;
            title?: string;
            prompt?: string;
            at?: string;
            intervalSeconds?: number;
            recurrence?: Recurrence;
          };
          context.signal.throwIfAborted();
          try {
            if (input.action === "list")
              return {
                jobs: (await store.list()).filter(
                  (job) => job.target.projectId === context.projectId,
                ),
              };
            if (input.action === "recover")
              return await recover(input.id, context.projectId);
            if (input.action === "create") {
              const captured = await scheduling.capture(context);
              if (!scheduling.target)
                throw new Error("Schedule target validation unavailable");
              const target = await scheduling.target(
                captured.projectId,
                "",
                captured.selection,
                captured.authorizationProjectId,
                captured.workspaceResource,
              );
              return await createSchedule(
                store,
                {
                  title: input.title ?? "",
                  prompt: input.prompt ?? "",
                  at: input.at,
                  intervalSeconds: input.intervalSeconds,
                  recurrence: input.recurrence,
                },
                target,
              );
            }
            return await updateJob(
              store,
              input.action,
              input.id,
              context.projectId,
            );
          } finally {
            if (input.action !== "list") host.invalidateUi?.();
          }
        },
      })),
    };
  };

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
