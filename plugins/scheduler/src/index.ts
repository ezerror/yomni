import type { PluginContext } from "@anypal/contracts/plugin";
import type { AgentPluginCapabilities } from "@anypal/plugin-sdk/agent";

import { join } from "node:path";
import { declaredTools } from "@anypal/plugin-sdk/agent";
import { type PluginModule } from "@anypal/plugin-sdk";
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
import manifest from "../pal-manifest.json";

type DomainPluginContext = PluginContext & AgentPluginCapabilities;

let inFlight: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setInterval> | undefined;
export const deactivate = async () => {
  clearInterval(timer);
  await inFlight;
};

export const activate: PluginModule<DomainPluginContext>["activate"] = async (
  host,
) => {
  const scheduling = host.scheduling;
  if (!scheduling) throw new Error("Scheduling host capability unavailable");
  const store = new ScheduleStore(join(host.storagePath, "schedules.json"));
  await store.initialize();
  let busy = false;
  let previous = JSON.stringify(await store.list());
  timer = setInterval(() => {
    if (busy || host.signal.aborted) return;
    busy = true;
    inFlight = (async () => {
      try {
        await reconcileRuns(store, scheduling.inspect, host.signal);
        await dispatchDue(
          store,
          async (job) => {
            if (!scheduling.prepare)
              throw new Error("Task conversation allocation unavailable");
            const target = await scheduling.prepare(
              job.target,
              job.title,
              job.newConversationEachRun === true,
              {
                taskId: job.id,
                workbenchId: "pal.scheduler.workbench",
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
            return scheduling.start(
              target,
              job.prompt,
              host.resources?.signal({
                projectId: target.authorizationProjectId ?? target.projectId,
              }) ?? host.signal,
            );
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
      if (!host.signal.aborted) console.warn("Schedule refresh failed", error);
    });
  }, 1000);
  timer.unref();
  host.signal.addEventListener("abort", () => clearInterval(timer), {
    once: true,
  });
  return {
    ui: schedulerUi(
      store,
      (id, projectId) => recoverJob(store, id, projectId, scheduling.inspect),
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
            return await recoverJob(
              store,
              input.id,
              context.projectId,
              scheduling.inspect,
            );
          if (input.action === "create") {
            const captured = await scheduling.capture(context);
            if (!scheduling.target)
              throw new Error("Schedule target validation unavailable");
            const target = await scheduling.target(
              captured.projectId,
              "",
              captured.selection,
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
