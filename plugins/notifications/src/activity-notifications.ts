import { AsyncResource } from "node:async_hooks";
import type { PluginContext, ServiceHandle } from "@anypal/contracts/plugin";
import type { TaskSnapshot, RunEvent } from "@anypal/contracts";
import type { AgentToolsApprovalSnapshot } from "@anypal/contracts/agent-tools";
import { PLATFORM_TASKS_CATALOG_CONTRACT } from "@anypal/contracts/plugin-catalog";
import { AGENT_TOOLS_CATALOG_CONTRACT } from "@anypal/contracts/agent-tools";
import { RUN_EXECUTION_QUERY } from "@anypal/contracts/run-execution";
import { CONVERSATION_WORKFLOW_QUERY } from "@anypal/contracts/conversation-workflow";
import type { ConversationWorkflowSnapshot } from "@anypal/contracts/conversation-workflow";
import type { NotificationService } from "./notification-service";

/** These are notification policies over ordinary public activity directories. */
export class ActivityNotifications {
  private readonly owned = AsyncResource.bind(<T>(operation: () => T) =>
    operation(),
  );
  private readonly followers = new Map<
    string,
    { key: string; controller: AbortController }
  >();
  private readonly work = new Set<Promise<unknown>>();
  private readonly taskStates = new Map<string, TaskSnapshot["status"]>();
  private readonly approvalProjects = new Map<string, string | undefined>();
  private readonly failures = new Set<string>();
  constructor(
    private readonly host: PluginContext,
    private readonly notifications: NotificationService,
  ) {}

  refresh() {
    if (
      !this.host
        .catalog!.list()
        .some(
          (entry) =>
            entry.manifest.id === this.host.pluginId && entry.available,
        )
    )
      return;
    if (
      !this.provider(AGENT_TOOLS_CATALOG_CONTRACT).length &&
      this.approvalProjects.size
    ) {
      const ended = [...this.approvalProjects];
      this.approvalProjects.clear();
      const settling = this.owned(async () => {
        for (const [id, project] of ended)
          await this.notifications.settle("system", `approval:${id}`, project);
      });
      this.work.add(settling);
      void settling
        .catch((error) => {
          if (!this.host.signal.aborted)
            console.warn(
              "Approval notification settlement is unavailable",
              error,
            );
        })
        .finally(() => this.work.delete(settling));
    }
    this.follow(
      "tasks",
      PLATFORM_TASKS_CATALOG_CONTRACT,
      "changed",
      async (handle, signal, initial) => {
        const tasks = (await handle.call(
          "list",
          {},
          { signal },
        )) as TaskSnapshot[];
        const current = new Set(tasks.map((task) => task.id));
        for (const id of this.taskStates.keys())
          if (!current.has(id)) this.taskStates.delete(id);
        for (const task of tasks) {
          const previous = this.taskStates.get(task.id);
          this.taskStates.set(task.id, task.status);
          const mode = task.presentation?.notify ?? "never";
          if (
            initial ||
            previous === task.status ||
            mode === "never" ||
            (task.status !== "failed" && task.status !== "succeeded") ||
            (mode === "on-failure" && task.status !== "failed")
          )
            continue;
          const zh = task.presentation?.locale?.startsWith("zh");
          await this.notifications.publish(
            task.owner,
            task.presentation?.ownerLabel ?? task.owner,
            {
              key: `task:${task.id}`,
              title: zh
                ? task.status === "failed"
                  ? "任务失败"
                  : "任务已完成"
                : task.status === "failed"
                  ? "Task failed"
                  : "Task completed",
              body: task.title,
              level: task.status === "failed" ? "error" : "success",
              ...(task.binding.sessionId
                ? {
                    target: {
                      type: "conversation",
                      sessionId: task.binding.sessionId,
                    },
                  }
                : {}),
            },
            task.binding.projectId,
          );
        }
      },
    );
    this.follow(
      "toolsCatalog",
      AGENT_TOOLS_CATALOG_CONTRACT,
      "changed",
      async (handle, signal) => {
        const snapshot = (await handle.call(
          "approvals",
          {},
          { signal },
        )) as AgentToolsApprovalSnapshot;
        const pending = new Set(snapshot.pending.map((item) => item.id));
        for (const [id, project] of this.approvalProjects)
          if (!pending.has(id)) {
            await this.notifications.settle(
              "system",
              `approval:${id}`,
              project,
            );
            this.approvalProjects.delete(id);
          }
        for (const item of snapshot.pending)
          if (!this.approvalProjects.has(item.id)) {
            const conversation = await this.conversation(
              item.sessionId,
              signal,
            );
            this.approvalProjects.set(item.id, conversation?.projectId);
            await this.notifications.publish(
              "system",
              "PAL",
              {
                key: `approval:${item.id}`,
                title: "Your confirmation is needed",
                body: item.title,
                level: "warning",
                pending: true,
                target: { type: "conversation", sessionId: item.sessionId },
              },
              conversation?.projectId,
            );
          }
      },
    );
    this.follow(
      "runs",
      RUN_EXECUTION_QUERY,
      "event",
      async (_handle, signal, initial, raw) => {
        if (initial) return;
        const event = raw as RunEvent;
        if (event?.type !== "run.failed" || this.failures.has(event.runId))
          return;
        const conversation = await this.conversation(event.sessionId, signal);
        if (
          !conversation ||
          conversation.deletedAt ||
          this.notifications.isViewed?.(
            {
              title: "",
              body: "",
              target: { type: "conversation", sessionId: event.sessionId },
            },
            conversation.projectId,
          )
        )
          return;
        this.failures.add(event.runId);
        await this.notifications.publish(
          "system",
          "PAL",
          {
            key: `run:${event.runId}`,
            title: "Conversation run failed",
            body: conversation.title,
            level: "error",
            target: { type: "conversation", sessionId: event.sessionId },
          },
          conversation.projectId,
        );
      },
    );
  }

  private provider(contract: { contract: string; apiVersion: number }) {
    return this.host.catalog!.list().flatMap((entry) =>
      entry.available
        ? Object.entries(entry.manifest.provides ?? {})
            .filter(
              ([, value]) =>
                value.contract === contract.contract &&
                value.apiVersion === contract.apiVersion,
            )
            .map(([service]) => ({
              provider: entry.manifest.id,
              service,
              generation: entry.generation,
            }))
        : [],
    );
  }
  private follow(
    alias: string,
    contract: { contract: string; apiVersion: number },
    event: string,
    consume: (
      handle: ServiceHandle,
      signal: AbortSignal,
      initial: boolean,
      event?: unknown,
    ) => Promise<void>,
  ) {
    const provider = this.provider(contract)[0];
    const key = provider
      ? `${provider.provider}:${provider.service}:${provider.generation}:${this.host
          .catalog!.list()
          .find((entry) => entry.manifest.id === this.host.pluginId)
          ?.grantedPermissions.join(",")}`
      : "";
    if ((this.followers.get(alias)?.key ?? "") === key) return;
    this.followers.get(alias)?.controller.abort();
    this.followers.delete(alias);
    if (!provider) return;
    const controller = new AbortController();
    this.followers.set(alias, { key, controller });
    const signal = AbortSignal.any([this.host.signal, controller.signal]);
    const running = this.owned(async () => {
      const handle = await this.host.selectService!(alias, provider, {
        signal,
      });
      const events = handle.subscribe(event, { signal });
      try {
        // Register first so a completion during the initial snapshot is not lost.
        const next = events.next();
        void next.catch(() => {});
        await consume(handle, signal, true);
        let item = await next;
        while (!item.done) {
          await consume(handle, signal, false, item.value);
          item = await events.next();
        }
      } finally {
        try {
          await events.return?.();
        } catch {
          /* provider stopped */
        }
      }
    });
    this.work.add(running);
    void running
      .catch((error) => {
        if (!signal.aborted)
          console.warn(
            "Activity notification subscription is unavailable",
            error,
          );
      })
      .finally(() => this.work.delete(running));
  }
  private async conversation(id: string, signal: AbortSignal) {
    const provider = this.provider(CONVERSATION_WORKFLOW_QUERY)[0];
    if (!provider) return undefined;
    const handle = await this.host.selectService!("conversations", provider, {
      signal,
    });
    return handle.call("get", { args: [id] }, { signal }) as Promise<
      ConversationWorkflowSnapshot | undefined
    >;
  }
  async close() {
    for (const value of this.followers.values()) value.controller.abort();
    this.followers.clear();
    await Promise.allSettled([...this.work]);
  }
}
