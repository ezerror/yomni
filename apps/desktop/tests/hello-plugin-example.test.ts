import { examplePath, pluginPath } from "../tools/workspace-paths.mjs";
import { buildSourcePlugin } from "../tools/plugin-build/source-build.mjs";
import { it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { declaredUiSlot } from "./fixtures/declared-ui-slot";

import { agentToolsRuntime } from "../../../tools/test-fixtures/agent-tools-runtime";

it("the hello example builds and loads through the standard pipeline and shares tool/UI state", async () => {
  const example = examplePath("plugins/hello");
  await buildSourcePlugin(example);
  const storage = await mkdtemp(join(tmpdir(), "yomni-hello-"));
  const owner = await agentToolsRuntime({
    root: storage,
    sources: [
      declaredUiSlot(pluginPath("composer"), "yomni.composer.before-input"),
      declaredUiSlot(
        pluginPath("app-conversations"),
        "yomni.app-conversations.panels",
      ),
      await localPluginSource(example),
    ],
  });
  const runtime = owner.runtime;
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
    await owner.client.setLoadingMode("example_hello", "resident");
    expect(runtime.ui.list("project")).toHaveLength(4);
    expect(
      runtime.ui.list("project").every((item) => item.frontend === "greeting"),
    ).toBe(true);
    await runtime.ui.request(
      { ...panel, action: { id: "save", value: "人工问候" } },
      context,
    );
    expect(await runtime.ui.request(panel, context)).toMatchObject({
      children: [{ text: "人工问候" }],
      data: { editable: true },
    });
    const tool = await owner.client.openExecutor(context);
    const execute = (input: unknown) =>
      tool.execute(
        { id: "hello-" + Math.random(), name: "example_hello", input },
        context,
      );
    const result = JSON.parse(await execute({ message: "模型问候" }));
    expect(await runtime.ui.request(panel, context)).toMatchObject({
      children: [{ text: "模型问候" }],
      data: { editable: true },
    });
    expect(
      await runtime.ui.request(
        { ...panel, sessionId: "two", locale: "en" },
        { ...context, sessionId: "two" },
      ),
    ).toMatchObject({
      children: [{ text: "Hello!" }],
      data: { editable: true },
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
    expect(JSON.parse(await execute({ message: " " }))).toHaveProperty("error");
    await tool.close();
    const longGreeting = "Hello ".repeat(1000).trim();
    await runtime.ui.request(
      { ...panel, action: { id: "save", value: longGreeting } },
      context,
    );
    expect(await runtime.ui.request(panel, context)).toMatchObject({
      data: { message: longGreeting },
    });
    await expect(
      runtime.ui.request(
        { ...panel, action: { id: "save", value: " " } },
        context,
      ),
    ).rejects.toThrow("greeting");
    await runtime.reconcile(new Set());
    expect(runtime.ui.list("project")).toEqual([]);
    await runtime.reconcile(owner.enabled);
    expect(await runtime.ui.request(panel, context)).toMatchObject({
      children: [{ text: "Hello!" }],
      data: { editable: true },
    });
  } finally {
    await owner.close();
    await rm(storage, { recursive: true, force: true });
  }
});
