import { examplePath } from "../tools/workspace-paths.mjs";
import { it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";

import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import { ToolRegistry } from "../packages/agent-host/src/tool-registry";

it("the no-build hello example imports through the standard loader and shares tool/UI state", async () => {
  const storage = await mkdtemp(join(tmpdir(), "modera-hello-"));
  const tools = new ToolRegistry();
  const runtime = new PluginRuntime(
    tools,
    () => true,
    async () => storage,
  );
  const context = {
    sessionId: "one",
    projectId: "project",
    runId: "test",
    signal: new AbortController().signal,
  };
  const panel = {
    id: "example.hello.panel",
    sessionId: "one",
    locale: "zh-CN",
  };
  try {
    runtime.add(await localPluginSource(examplePath("plugins/hello")));
    await runtime.reconcile(new Set(["example.hello"]));
    expect(runtime.ui.list("project")).toHaveLength(4);
    expect(
      runtime.ui.list("project").every((item) => item.frontend === "greeting"),
    ).toBe(true);
    await runtime.ui.request(
      { ...panel, action: { id: "save", value: "人工问候" } },
      context,
    );
    expect(await runtime.ui.request(panel, context)).toMatchObject({
      children: [{ text: "人工问候" }, { type: "form" }],
    });
    const tool = tools.get("example_hello")!.contribution;
    const result = await tool.execute({ message: "模型问候" }, context);
    expect(await runtime.ui.request(panel, context)).toMatchObject({
      children: [{ text: "模型问候" }, { type: "form" }],
    });
    expect(
      await runtime.ui.request(
        { ...panel, sessionId: "two", locale: "en" },
        { ...context, sessionId: "two" },
      ),
    ).toMatchObject({
      children: [{ text: "Hello!" }, { type: "form" }],
    });
    await runtime.ui.request(
      { ...panel, action: { id: "save", value: "之后的修改" } },
      context,
    );
    const card = await runtime.ui.request(
      {
        ...panel,
        id: "example.hello.result",
        tool: {
          name: "example_hello",
          input: { message: "模型问候" },
          result: JSON.stringify(result),
        },
      },
      context,
    );
    expect(card).toMatchObject({
      children: [{ text: "模型问候" }, { type: "open-slot", target: panel.id }],
    });
    await expect(tool.execute({ message: " " }, context)).rejects.toThrow();
    await expect(
      runtime.ui.request(
        { ...panel, action: { id: "save", value: "x".repeat(201) } },
        context,
      ),
    ).rejects.toThrow();
    await runtime.reconcile(new Set());
    expect(runtime.ui.list("project")).toEqual([]);
    await runtime.reconcile(new Set(["example.hello"]));
    expect(await runtime.ui.request(panel, context)).toMatchObject({
      children: [{ text: "Hello!" }, { type: "form" }],
    });
  } finally {
    await runtime.close();
    await rm(storage, { recursive: true, force: true });
  }
});
