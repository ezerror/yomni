import { expect, it } from "vitest";
import { PluginRuntime } from "@anypal/plugin-host";
import { TaskGateway } from "@anypal/plugin-host";
import type { PublicSource } from "../src/main/public-capabilities/source";

it.each([false, true])(
  "runs plugin maintenance independently of a launching project (%s) and revokes it with its owner",
  async (scoped) => {
    const owner = "example.maintenance";
    const resource = new AbortController();
    const runtime = new PluginRuntime(
      [
        {
          executionSignal: (context) =>
            context.projectId ? resource.signal : new AbortController().signal,
        },
      ],
      () => true,
      async () => "storage",
    );
    runtime.add({
      manifest: {
        id: owner,
        name: "Maintenance",
        version: "1",
        apiVersion: 1,
        main: "index.js",
        permissions: [],
        declarations: {},
      },
      load: async () => ({ activate: async () => ({}) }),
    });
    await runtime.reconcile(new Set([owner]));
    let taskSignal: AbortSignal | undefined;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    runtime.commands.register(
      owner,
      [
        {
          id: `${owner}.download`,
          title: "Download",
          inputSchema: { type: "object" },
          requiredPermissions: [],
          async run(_input, execution) {
            expect(execution.context.projectId).toBeUndefined();
            expect(execution.context.workspacePath).toBeUndefined();
            taskSignal = execution.task!.signal;
            execution.task!.update({ completed: 12, unit: "bytes" });
            entered();
            await new Promise<void>((resolve) =>
              taskSignal!.addEventListener("abort", () => resolve(), {
                once: true,
              }),
            );
          },
        },
      ],
      runtime.lifetime(owner).signal,
    );
    const request = new AbortController();
    const source: PublicSource = {
      id: owner,
      owner,
      label: "Maintenance",
      signal: request.signal,
      taskSignal: resource.signal,
      window: undefined,
      visible: () => false,
      admits: () => true,
      context: {
        ...(scoped
          ? { projectId: "launching-project", workspacePath: "/project" }
          : {}),
        sessionId: "",
        runId: "",
        signal: request.signal,
      },
      request: { id: owner, sessionId: "", locale: "en" },
    };
    const gateway = new TaskGateway(runtime);
    try {
      const id = (await gateway.call(source, "tasks.submit", {
        title: "Download model",
        command: `${owner}.download`,
        input: {},
        notify: "never",
        ...(scoped ? { scope: "plugin" } : {}),
      })) as string;
      await started;
      request.abort();
      resource.abort();
      expect(taskSignal?.aborted).toBe(false);
      expect(runtime.tasks.snapshot(id)).toMatchObject({
        scope: "plugin",
        binding: {},
        status: "running",
        progress: { completed: 12, unit: "bytes" },
      });
      const elsewhere = {
        ...source,
        context: { ...source.context, projectId: "other-project" },
      };
      expect(
        await gateway.call(elsewhere, "tasks.snapshot", { id }),
      ).toMatchObject({ id });
      await expect(
        gateway.call({ ...source, owner: "example.other" }, "tasks.snapshot", {
          id,
        }),
      ).rejects.toThrow("unavailable");
      await runtime.reconcile(new Set());
      expect(taskSignal?.aborted).toBe(true);
      await expect(
        gateway.call(source, "tasks.result", { id }),
      ).rejects.toThrow("unavailable");
    } finally {
      await runtime.close();
    }
  },
);
