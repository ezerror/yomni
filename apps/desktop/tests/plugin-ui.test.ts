import { it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentPluginRuntime as PluginRuntime } from "@anypal/agent-host";
import { ToolRegistry } from "../../../packages/agent-host/src/tool-registry";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import { builtPlugin } from "./built-plugin";

const context = {
  sessionId: "one",
  projectId: "p",
  runId: "ui",
  signal: new AbortController().signal,
};
it("notifies the owning contribution when a mounted UI is removed", async () => {
  const unmounted: string[] = [];
  const registry = new UiRegistry(() => true);
  registry.register(
    "example.panel",
    {
      id: "example.panel.view",
      slot: "pal.ui.panel",
      scope: "project",
      requiredPermissions: [],
      render: async () => ({ title: "Panel", children: [] }),
      unmount: async (request) => {
        if (request.mountId) unmounted.push(request.mountId);
      },
    },
    context.signal,
  );
  const request = {
    id: "example.panel.view",
    sessionId: "",
    projectId: "p",
    locale: "en",
    mountId: "bd9b6937-dafa-44a5-97a5-efb9c817a4f6",
  };
  await registry.request(request, context);
  await registry.unmount(request, context);
  expect(unmounted).toEqual([request.mountId]);
});
it("native session mount requires a declared workbench action and revocable grants", () => {
  let granted = true;
  const contribution = {
    id: "example.canvas.home",
    slot: "pal.ui.workbench" as const,
    hostRenderer: "home",
    workbench: { title: "Canvas" },
    conversationView: {
      title: "Canvas",
      placement: "workbench" as const,
      sessionMountAction: "sessions.mount",
    },
    requiredPermissions: [
      "pal.history.read" as const,
      "pal.storage.write" as const,
    ],
    actions: ["sessions.mount"],
    act: async () => {},
    render: async () => ({ title: "Canvas", children: [] }),
  };
  const registry = new UiRegistry(() => granted);
  registry.register("example.canvas", contribution, context.signal);
  expect(registry.list("p")[0]?.conversationView?.sessionMountAction).toBe(
    "sessions.mount",
  );
  granted = false;
  expect(registry.list("p")).toEqual([]);
  const { act: _act, ...withoutAct } = contribution;
  for (const invalid of [
    withoutAct,
    { ...contribution, actions: [] },
    { ...contribution, requiredPermissions: ["pal.history.read" as const] },
    { ...contribution, requiredPermissions: ["pal.storage.write" as const] },
    {
      ...contribution,
      conversationView: {
        ...contribution.conversationView,
        placement: "conversation" as const,
      },
    },
  ]) {
    expect(() =>
      new UiRegistry(() => true).register(
        "example.canvas",
        invalid,
        context.signal,
      ),
    ).toThrow();
  }
});
it("workbench network icons remain a validated public descriptor", () => {
  const registry = new UiRegistry(() => true);
  registry.register(
    "example.canvas",
    {
      id: "example.canvas.home",
      slot: "pal.ui.workbench",
      hostRenderer: "home",
      requiredPermissions: [],
      workbench: { title: "Canvas", icon: "network" },
      render: async () => ({ title: "Canvas", children: [] }),
    },
    context.signal,
  );
  expect(registry.list("p")[0]?.workbench?.icon).toBe("network");
});
it("native conversation requests require an explicit workbench and model generation grant", () => {
  const contribution = {
    id: "example.canvas.home",
    slot: "pal.ui.workbench" as const,
    hostRenderer: "home",
    workbench: { title: "Canvas" },
    conversationView: {
      title: "Canvas",
      placement: "workbench" as const,
      nativeRequests: true,
    },
    requiredPermissions: [
      "pal.history.read" as const,
      "pal.models.generate" as const,
    ],
    render: async () => ({ title: "Canvas", children: [] }),
  };
  const registry = new UiRegistry(() => true);
  registry.register("example.canvas", contribution, context.signal);
  expect(registry.list("p")[0]?.conversationView?.nativeRequests).toBe(true);
  for (const invalid of [
    { ...contribution, requiredPermissions: ["pal.history.read" as const] },
    {
      ...contribution,
      conversationView: {
        ...contribution.conversationView,
        placement: "conversation" as const,
      },
    },
  ])
    expect(() =>
      new UiRegistry(() => true).register(
        "example.canvas",
        invalid,
        context.signal,
      ),
    ).toThrow("Native requests");
});
it("independent material workbenches explicitly require history and storage grants", () => {
  let available = true;
  const registry = new UiRegistry(() => available);
  const contribution = {
    id: "example.canvas.home",
    slot: "pal.ui.workbench" as const,
    hostRenderer: "home",
    workbench: { title: "Canvas" },
    conversationView: {
      title: "Canvas",
      placement: "workbench" as const,
      materials: true,
    },
    requiredPermissions: [
      "pal.history.read" as const,
      "pal.storage.write" as const,
    ],
    render: async () => ({ title: "Canvas", children: [] }),
  };
  registry.register("example.canvas", contribution, context.signal);
  expect(registry.list("p")[0]?.conversationView?.materials).toBe(true);
  available = false;
  expect(registry.list("p")).toEqual([]);
  for (const invalid of [
    { ...contribution, requiredPermissions: ["pal.history.read" as const] },
    { ...contribution, requiredPermissions: ["pal.storage.write" as const] },
    {
      ...contribution,
      conversationView: {
        ...contribution.conversationView,
        placement: "conversation" as const,
      },
    },
  ])
    expect(() =>
      new UiRegistry(() => true).register(
        "example.canvas",
        invalid,
        context.signal,
      ),
    ).toThrow();
  const drop = {
    ...contribution,
    actions: ["material.add"],
    act: async () => {},
    conversationView: {
      ...contribution.conversationView,
      materialDropAction: "material.add",
    },
  };
  const validDrop = new UiRegistry(() => true);
  validDrop.register("example.canvas", drop, context.signal);
  expect(validDrop.list("p")[0]?.conversationView?.materialDropAction).toBe(
    "material.add",
  );
  const { act: _act, ...withoutAction } = drop;
  for (const invalid of [
    { ...drop, actions: [] },
    withoutAction,
    {
      ...drop,
      conversationView: { ...drop.conversationView, materials: false },
    },
  ])
    expect(() =>
      new UiRegistry(() => true).register(
        "example.canvas",
        invalid,
        context.signal,
      ),
    ).toThrow("Material drop");
});
it("terminal bindings require a declared native panel and enforce revocation on every operation", () => {
  let enabled = true,
    writes = 0;
  const registry = new UiRegistry(() => enabled);
  const controller = new AbortController();
  const contribution = {
    id: "example.term.panel",
    slot: "pal.ui.panel" as const,
    frontend: "term",
    nativeCapabilities: ["terminal" as const],
    requiredPermissions: ["pal.process.spawn" as const],
    render: async () => ({ title: "Terminal", children: [] }),
    bindTerminal: () => ({
      snapshot: () => ({
        id: "pty-one",
        shell: "shell",
        cwd: "root",
        raw: "",
        baseOffset: 0,
        nextCursor: 0,
        alive: true,
        exitCode: null,
      }),
      write: () => {
        writes++;
      },
      resize: () => {},
      subscribe: () => () => {},
    }),
  };
  expect(() =>
    new UiRegistry(() => true).register(
      "example.term",
      { ...contribution, nativeCapabilities: [] },
      controller.signal,
    ),
  ).toThrow();
  registry.register("example.term", contribution, controller.signal);
  expect(() =>
    registry.bindTerminal(
      { id: contribution.id, sessionId: "other", locale: "en" },
      context,
    ),
  ).toThrow();
  const port = registry.bindTerminal(
    { id: contribution.id, sessionId: "one", locale: "en" },
    context,
  );
  port.write("x");
  expect(writes).toBe(1);
  enabled = false;
  expect(() => port.write("y")).toThrow();
  enabled = true;
  controller.abort();
  expect(() => port.snapshot()).toThrow();
});
it("panel stage references remain within the contributing plugin", () => {
  const registry = new UiRegistry(() => true);
  const panel = {
    id: "example.pet.panel",
    slot: "pal.ui.panel" as const,
    stageId: "example.pet.stage",
    requiredPermissions: [],
    render: async () => ({ title: "Pet", children: [] }),
  };
  registry.register("example.pet", panel, context.signal);
  expect(registry.list("p")[0]?.stageId).toBe("example.pet.stage");
  for (const invalid of [
    { ...panel, stageId: "other.pet.stage" },
    { ...panel, slot: "pal.conversation.header" as const },
  ]) {
    const isolated = new UiRegistry(() => true);
    expect(() =>
      isolated.register("example.pet", invalid, context.signal),
    ).toThrow();
  }
});
it("stage composer themes accept colors, never host CSS or executable styling", () => {
  const registry = new UiRegistry(() => true);
  const palette = {
    surface: "#fff9e9ed",
    text: "#514b38",
    muted: "#847c61",
    border: "#b9b394",
    accent: "#82956a",
  };
  const contribution = {
    id: "example.stage.home",
    slot: "pal.conversation.stage" as const,
    frontend: "home",
    requiredPermissions: [],
    stage: {
      title: "Example",
      embedded: true,
      composerTheme: { light: palette, dark: palette },
    },
    render: async () => ({ title: "Example", children: [] }),
  };
  expect(() =>
    registry.register("example.stage", contribution, context.signal),
  ).not.toThrow();
  expect(() =>
    registry.register(
      "example.stage",
      {
        ...contribution,
        stage: {
          ...contribution.stage,
          composerTheme: {
            light: { ...palette, surface: "url(https://example.com)" },
            dark: palette,
          },
        },
      },
      context.signal,
    ),
  ).toThrow();
});
it("result actions require a call binding and declared action; approvals remain read-only", async () => {
  const registry = new UiRegistry(() => true);
  let invoked = 0;
  const contribution = {
    id: "example.console.result",
    slot: "pal.tool.result" as const,
    requiredPermissions: [],
    toolNames: ["example_console"],
    actions: ["send"],
    act: async () => {
      invoked++;
    },
    render: async () => ({
      title: "Console",
      live: true,
      children: [
        {
          type: "console" as const,
          cwd: "project",
          command: "echo test",
          output: "test",
        },
      ],
    }),
  };
  registry.register("example.console", contribution, context.signal);
  const request = {
    id: contribution.id,
    sessionId: "one",
    locale: "en",
    tool: { name: "example_console", input: {} },
    action: { id: "send" },
  };
  await expect(registry.request(request, context)).rejects.toThrow(
    "action unavailable",
  );
  expect(
    await registry.request({ ...request, toolCallId: "call-1" }, context),
  ).toMatchObject({ live: true });
  expect(invoked).toBe(1);
  registry.register(
    "example.console",
    {
      ...contribution,
      id: "example.console.approval",
      slot: "pal.tool.approval",
    },
    context.signal,
  );
  await expect(
    registry.request(
      { ...request, id: "example.console.approval", toolCallId: "call-1" },
      context,
    ),
  ).rejects.toThrow("action unavailable");
  expect(invoked).toBe(1);
});
it("TODO UI and tool share storage; contributions revoke with project enable state", async () => {
  const root = await mkdtemp(join(tmpdir(), "packages/ui-"));
  // The todo plugin is the vehicle: it is loaded the way an installed plugin
  // would be, so nothing here depends on the plugin's source tree.
  const todo = await builtPlugin("todo");
  let enabled = true;
  const tools = new ToolRegistry();
  const runtime = new PluginRuntime(
    tools,
    () => enabled,
    async () => root,
  );
  try {
    runtime.add(todo.source);
    await runtime.reconcile(new Set([todo.source.manifest.id]));
    expect(runtime.ui.list("p")).toHaveLength(2);
    const request = {
      id: "pal.todo.panel",
      sessionId: "one",
      locale: "zh-CN",
    };
    await expect(
      runtime.ui.request(
        { ...request, action: { id: "add", value: "人工任务" } },
        context,
      ),
    ).rejects.toThrow("action unavailable");
    const tool = tools.get("todo_manage")!.contribution;
    await tool.execute({ action: "add", content: "人工任务" }, context);
    expect(await tool.execute({ action: "get" }, context)).toMatchObject({
      todos: [{ content: "人工任务" }],
    });
    await tool.execute({ action: "add", content: "模型任务" }, context);
    expect(await runtime.ui.request(request, context)).toMatchObject({
      badge: "0/2 已完成",
    });
    expect(
      await runtime.ui.request(
        { ...request, sessionId: "two" },
        { ...context, sessionId: "two" },
      ),
    ).toMatchObject({ badge: "0/0 已完成" });
    await expect(
      runtime.ui.request(
        { ...request, action: { id: "execute-shell" } },
        context,
      ),
    ).rejects.toThrow("action unavailable");
    enabled = false;
    await runtime.reconcile(new Set());
    expect(runtime.ui.list("p")).toEqual([]);
    await expect(runtime.ui.request(request, context)).rejects.toThrow(
      "unavailable",
    );
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("UI registry accepts arbitrary plugin IDs, rejects invalid views and revokes pending requests", async () => {
  let enabled = true;
  const registry = new UiRegistry(() => enabled);
  const descriptor = {
    id: "example.notes.panel",
    slot: "pal.conversation.header" as const,
    requiredPermissions: [],
  };
  const signal = new AbortController().signal;
  const dispose = registry.register(
    "example.notes",
    {
      ...descriptor,
      render: async () => ({
        title: "Notes",
        children: [{ type: "text", text: "<script>not HTML</script>" }],
      }),
    },
    signal,
  );
  expect(registry.list("p")[0]?.owner).toBe("example.notes");
  expect(() =>
    registry.register(
      "example.notes",
      { ...descriptor, render: async () => ({ title: "", children: [] }) },
      signal,
    ),
  ).toThrow("duplicate");
  dispose();
  const revoke = registry.register(
    "example.notes",
    {
      ...descriptor,
      render: async () =>
        ({ title: "bad", children: [{ type: "html", html: "x" }] }) as never,
    },
    signal,
  );
  await expect(
    registry.request(
      { id: descriptor.id, sessionId: "one", locale: "en" },
      context,
    ),
  ).rejects.toThrow();
  revoke();
  registry.register(
    "example.notes",
    { ...descriptor, render: () => new Promise(() => {}) },
    signal,
  );
  const pending = registry.request(
    { id: descriptor.id, sessionId: "one", locale: "en" },
    context,
  );
  enabled = false;
  registry.reconcile();
  await expect(pending).rejects.toThrow("disabled");
});

it("bounds embedded documents to extension slots and allows declared overlay actions", async () => {
  const registry = new UiRegistry(() => true);
  for (const slot of [
    "pal.conversation.composer",
    "pal.conversation.composer.dock",
    "pal.sidebar.footer.action",
    "pal.settings.general.item",
    "pal.settings.theme.item",
    "pal.window.overlay",
    "pal.ui.panel",
  ] as const) {
    const id = `example.embed.${slot}`;
    registry.register(
      "example.embed",
      {
        id,
        slot,
        requiredPermissions: [],
        actions: ["go"],
        act: async () => {},
        render: async () => ({
          title: "Guest",
          surface: { html: "<p>Plugin owned</p>", width: 70, height: 112 },
          data: { custom: true },
          children: [],
        }),
      },
      context.signal,
    );
    const request = { id, sessionId: context.sessionId, locale: "en" };
    if (slot === "pal.ui.panel")
      await expect(registry.request(request, context)).rejects.toThrow(
        "embedded surface slot",
      );
    else
      expect(await registry.request(request, context)).toMatchObject({
        data: { custom: true },
        surface: { width: 70 },
      });
    if (slot === "pal.window.overlay")
      await expect(
        registry.request({ ...request, action: { id: "go" } }, context),
      ).resolves.toMatchObject({ title: "Guest" });
  }
});

it("exposes validated conversation stages without host capabilities", () => {
  const registry = new UiRegistry(() => true);
  registry.register(
    "example.pet",
    {
      id: "example.pet.stage",
      slot: "pal.conversation.stage",
      stage: { title: "Example Stage" },
      frontend: "scene",
      requiredPermissions: [],
      render: async () => ({ title: "Example Stage", children: [] }),
    },
    context.signal,
  );
  expect(registry.list("p")[0]).toMatchObject({
    owner: "example.pet",
    slot: "pal.conversation.stage",
    stage: { title: "Example Stage" },
  });
  expect(() =>
    registry.register(
      "example.bad",
      {
        id: "example.bad.stage",
        slot: "pal.conversation.stage",
        requiredPermissions: [],
        render: async () => ({ title: "Bad", children: [] }),
      },
      context.signal,
    ),
  ).toThrow("requires stage metadata");
});
