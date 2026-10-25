import { z } from "zod";
import { cancellable, type PluginRuntime } from "@anypal/plugin-host";
import type { TaskSnapshot, TaskSubmit } from "@anypal/contracts";
import type { PublicSource } from "./source";
const submit = z
  .object({
    title: z.string().min(1).max(160),
    command: z.string().min(1).max(120),
    input: z.unknown(),
    scope: z.enum(["view", "session", "project"]).optional(),
    key: z.string().min(1).max(120).optional(),
    notify: z.enum(["never", "on-failure", "on-complete"]).optional(),
  })
  .strict();
const idInput = z.object({ id: z.string().min(1).max(200) }).strict();
/** Owner/scope admission and command adaptation; task state remains in the runtime service. */
export class TaskGateway {
  private readonly taskSources = new Map<
    string,
    {
      owner: string;
      fingerprint: string;
      signal: AbortSignal;
      binding: TaskSnapshot["binding"];
      key?: string;
      scope: TaskSnapshot["scope"];
      source: string;
    }
  >();
  constructor(
    private readonly runtime: PluginRuntime,
    private readonly notify: (
      owner: string,
      label: string,
      input: import("@anypal/contracts").NotificationInput,
      projectId?: string,
    ) => Promise<unknown>,
  ) {}
  reset() {
    this.runtime.tasks.reset();
    this.taskSources.clear();
  }
  private assertTask(source: PublicSource, id: string) {
    const task = this.runtime.tasks.snapshot(id);
    const origin = this.taskSources.get(id);
    if (
      this.runtime.tasks.revoked(id) ||
      task.owner !== source.owner ||
      origin?.signal.aborted ||
      task.binding.projectId !== source.context.projectId ||
      (task.scope === "session" &&
        task.binding.sessionId !== source.context.sessionId) ||
      (task.scope === "view" && origin?.source !== source.id)
    )
      throw new Error("Task unavailable");
    return task;
  }
  async call(
    source: PublicSource,
    operation: string,
    input: unknown,
  ): Promise<unknown> {
    if (operation === "tasks.submit") {
      const value = structuredClone(submit.parse(input)) as TaskSubmit;
      const scope =
        value.scope ?? (source.context.sessionId ? "session" : "project");
      if (
        !source.context.projectId ||
        (scope === "view" && !source.viewId) ||
        (scope === "session" && !source.context.sessionId)
      )
        throw new Error("Task scope unavailable");
      if (source.allowed && !source.allowed.includes(value.command))
        throw new Error("Command not admitted by this surface");
      const commandSignal = this.runtime.commands.admitTask(
        source.owner,
        value.command,
        value.input,
        source.context,
        source.request,
        source.commandAuthority,
      );
      const context = structuredClone({ ...source.context, signal: undefined });
      const signal = AbortSignal.any([
        source.taskSignal,
        commandSignal,
        ...(scope === "view" ? [source.signal] : []),
      ]);
      const liveIds = new Set(this.runtime.tasks.list().map((t) => t.id));
      for (const id of this.taskSources.keys())
        if (!liveIds.has(id)) this.taskSources.delete(id);
      const fingerprint = JSON.stringify({
        command: value.command,
        input: value.input,
        resource: source.request.resource,
        workspacePath: context.workspacePath,
        sessionId: context.sessionId,
      });
      const previous =
        value.key &&
        [...this.taskSources.entries()].find(
          ([id, o]) =>
            o.owner === source.owner &&
            o.key === value.key &&
            o.scope === scope &&
            o.binding.projectId === source.context.projectId &&
            (scope !== "session" ||
              o.binding.sessionId === source.context.sessionId) &&
            (scope !== "view" || o.source === source.id) &&
            !o.signal.aborted &&
            !this.runtime.tasks.revoked(id) &&
            ["queued", "running", "cancelling"].includes(
              this.runtime.tasks.snapshot(id).status,
            ),
        );
      if (previous) {
        if (previous[1].fingerprint !== fingerprint)
          throw new Error(
            "Task key already active with different input or binding",
          );
        return previous[0];
      }
      const id = this.runtime.startTask({
        owner: source.owner,
        title: value.title,
        binding: {
          projectId: context.projectId,
          sessionId: context.sessionId,
          workspacePath: context.workspacePath,
        },
        scope,
        signal,
        run: (task) =>
          this.runtime.commands.executeTask(
            source.owner,
            value.command,
            value.input,
            { ...context, signal: task.signal },
            source.request,
            task,
            source.commandAuthority,
          ),
      });
      this.taskSources.set(id, {
        fingerprint,
        owner: source.owner,
        signal,
        binding: { projectId: context.projectId, sessionId: context.sessionId },
        scope,
        source: source.id,
        ...(value.key ? { key: value.key } : {}),
      });
      void this.runtime.tasks
        .result(id)
        .catch(() => {})
        .then(async () => {
          const t = this.runtime.tasks.snapshot(id);
          if (
            signal.aborted ||
            (value.notify ?? "on-failure") === "never" ||
            t.status === "cancelled" ||
            ((value.notify ?? "on-failure") === "on-failure" &&
              t.status !== "failed")
          )
            return;
          try {
            await this.notify(
              source.owner,
              source.label,
              {
                key: `task:${id}`,
                title: t.status === "failed" ? "任务失败" : "任务已完成",
                body: `${t.title}（${id}）`,
                level: t.status === "failed" ? "error" : "success",
                ...(context.sessionId
                  ? {
                      target: {
                        type: "conversation",
                        sessionId: context.sessionId,
                      },
                    }
                  : {}),
              },
              context.projectId,
            );
          } catch (error) {
            console.warn("[Task notification]", error);
          }
        })
        .catch((error) => console.warn("[Task notification delivery]", error));
      return id;
    }
    if (operation === "tasks.list") {
      const value = z
        .object({
          status: z
            .array(
              z.enum([
                "queued",
                "running",
                "cancelling",
                "succeeded",
                "failed",
                "cancelled",
              ]),
            )
            .optional(),
        })
        .strict()
        .parse(input);
      return this.runtime.tasks.list().filter((t) => {
        try {
          this.assertTask(source, t.id);
          return !value.status || value.status.includes(t.status);
        } catch {
          return false;
        }
      });
    }
    if (operation.startsWith("tasks.")) {
      const id = idInput.parse(input).id;
      this.assertTask(source, id);
      if (operation === "tasks.snapshot")
        return this.runtime.tasks.snapshot(id);
      if (operation === "tasks.cancel") return this.runtime.tasks.cancel(id);
      if (operation === "tasks.result") {
        const result = await cancellable(
          this.runtime.tasks.result(id),
          source.signal,
        );
        source.signal.throwIfAborted();
        this.assertTask(source, id);
        return result;
      }
    }
    throw new Error("Unknown task operation");
  }
}
