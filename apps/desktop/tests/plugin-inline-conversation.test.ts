import { expect, it, vi } from "vitest";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import {
  AgentPluginRuntime as PluginRuntime,
  ToolRegistry,
} from "@anypal/agent-host";

it("activates trusted inline modules and keeps explicit action budgets scoped to the contribution", async () => {
  const context = {
    sessionId: "s",
    projectId: "p",
    runId: "ui",
    signal: new AbortController().signal,
  };
  const act = vi.fn(async () => {});
  const contribution = {
    id: "example.inline.tasks",
    slot: "pal.conversation.before-composer" as const,
    hostRenderer: "tasks",
    requiredPermissions: [],
    actions: ["save"],
    actionLimits: { maxValueChars: 40000 },
    render: async () => ({ title: "Tasks", children: [] }),
    act,
  };
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => "unused",
  );
  runtime.add({
    manifest: {
      declarations: {
        provides: {
          ui: [
            {
              id: "example.inline.tasks",
              slot: "pal.conversation.before-composer",
            },
          ],
        },
      },
      apiVersion: 1,
      id: "example.inline",
      name: "Inline",
      version: "0.1.0",
      main: "index.cjs",
      permissions: [],
      extensions: ["pal.conversation.before-composer"],
      hostRenderers: { tasks: { entry: "tasks.js", root: "ui" } },
    },
    load: async () => ({ activate: async () => ({ ui: [contribution] }) }),
    readFrontend: async () => ({
      body: new Uint8Array(),
      mime: "text/javascript",
    }),
  });
  try {
    await runtime.reconcile(new Set(["example.inline"]));
    expect(runtime.ui.list("p")).toMatchObject([
      { slot: "pal.conversation.before-composer", hostRenderer: "tasks" },
    ]);
    await runtime.ui.request(
      {
        id: contribution.id,
        sessionId: "s",
        locale: "en",
        action: { id: "save", value: "a".repeat(4001) },
      },
      context,
    );
    expect(act).toHaveBeenCalledOnce();
    await expect(
      runtime.ui.request(
        {
          id: contribution.id,
          sessionId: "s",
          locale: "en",
          action: { id: "save", value: "a".repeat(40001) },
        },
        context,
      ),
    ).rejects.toThrow("declared input limit");
    const { hostRenderer: _renderer, ...withoutRenderer } = contribution;
    expect(() =>
      new UiRegistry(() => true).register(
        "example.inline",
        withoutRenderer,
        context.signal,
      ),
    ).toThrow("Extended action limits require a panel or a host renderer");
  } finally {
    await runtime.close();
  }
});
