import { expect, test, vi } from "vitest";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";
import { actionSchema } from "../src/main/plugin-surfaces/policy";

const context = {
  projectId: "project",
  sessionId: "",
  runId: "ui",
  signal: new AbortController().signal,
};
test("accepts hidden state from an inline plugin view", async () => {
  let hidden = true;
  const registry = new UiRegistry(() => true);
  registry.register(
    "example.inline",
    {
      id: "example.inline.indicator",
      slot: "yomni.conversation.before-composer",
      requiredPermissions: [],
      render: async () => ({ title: "Indicator", hidden, children: [] }),
    },
    context.signal,
  );
  const request = {
    id: "example.inline.indicator",
    sessionId: context.sessionId,
    locale: "en",
  };
  expect((await registry.request(request, context)).hidden).toBe(true);
  hidden = false;
  expect((await registry.request(request, context)).hidden).toBe(false);
});
test("floating before-composer layout is opt-in and scoped to its slot", () => {
  const contribution = {
    id: "example.inline.indicator",
    slot: "yomni.conversation.before-composer" as const,
    beforeComposerLayout: "floating" as const,
    requiredPermissions: [],
    render: async () => ({ title: "Indicator", children: [] }),
  };
  const registry = new UiRegistry(() => true);
  registry.register("example.inline", contribution, context.signal);
  expect(registry.list(context.projectId)[0]?.beforeComposerLayout).toBe(
    "floating",
  );
  expect(() =>
    new UiRegistry(() => true).register(
      "example.inline",
      { ...contribution, slot: "yomni.ui.panel" },
      context.signal,
    ),
  ).toThrow("Floating layout requires a before-composer UI slot");
});
test("message presentation requires a trusted opt-in and preserves the request mode", async () => {
  const contribution = {
    id: "example.review.panel",
    slot: "yomni.ui.panel" as const,
    hostRenderer: "review",
    messagePresentation: true,
    requiredPermissions: [],
    render: async (request: { presentation?: "message" }) => ({
      title: "Review",
      children: [],
      data: request.presentation,
    }),
  };
  const registry = new UiRegistry(() => true);
  registry.register("example.review", contribution, context.signal);
  expect(registry.list("project")[0]?.messagePresentation).toBe(true);
  const request = {
    id: contribution.id,
    sessionId: context.sessionId,
    locale: "en",
    presentation: "message" as const,
  };
  expect((await registry.request(request, context)).data).toBe("message");
  const { hostRenderer: _hostRenderer, ...withoutHostRenderer } = contribution;
  for (const invalid of [
    withoutHostRenderer,
    { ...contribution, slot: "yomni.conversation.header" as const },
  ]) {
    expect(() =>
      new UiRegistry(() => true).register(
        "example.review",
        invalid,
        context.signal,
      ),
    ).toThrow("Message presentation");
  }
  const split = new UiRegistry(() => true);
  split.register("example.review", { ...contribution, messageRenderer: "summary" }, context.signal);
  expect(split.list("project")[0]?.messageRenderer).toBe("summary");
  expect(() => new UiRegistry(() => true).register("example.review", {
    ...contribution, messagePresentation: false, messageRenderer: "summary",
  }, context.signal)).toThrow("message-capable panel");
  const ordinary = new UiRegistry(() => true);
  ordinary.register(
    "example.review",
    { ...contribution, messagePresentation: false },
    context.signal,
  );
  await expect(ordinary.request(request, context)).rejects.toThrow(
    "Message presentation unavailable",
  );
});
test("conversation views are frontend workbench opt-ins with copied metadata", () => {
  const registry = new UiRegistry(() => true);
  const metadata = { title: "Graph", locales: { "zh-CN": { title: "图" } } };
  const contribution = {
    id: "example.graph.workbench",
    slot: "yomni.ui.workbench" as const,
    hostRenderer: "graph",
    workbench: { title: "Graph" },
    conversationView: metadata,
    requiredPermissions: ["yomni.history.read" as const],
    render: async () => ({ title: "Graph", children: [] }),
  };
  registry.register("example.graph", contribution, context.signal);
  metadata.locales["zh-CN"].title = "Changed";
  const listed = registry.list("project")[0]!;
  expect(listed.conversationView?.locales?.["zh-CN"]?.title).toBe("图");
  listed.conversationView!.title = "Mutated";
  expect(registry.list("project")[0]!.conversationView?.title).toBe("Graph");
  const { hostRenderer: _hostRenderer, ...withoutFrontend } = contribution;
  expect(() =>
    new UiRegistry(() => true).register(
      "example.graph",
      withoutFrontend,
      context.signal,
    ),
  ).toThrow("host-rendered workbench");
  expect(() =>
    new UiRegistry(() => true).register(
      "example.graph",
      { ...contribution, slot: "yomni.conversation.header" },
      context.signal,
    ),
  ).toThrow();
  expect(() =>
    new UiRegistry(() => true).register(
      "example.graph",
      { ...contribution, requiredPermissions: [] },
      context.signal,
    ),
  ).toThrow("yomni.history.read");
});
test("action transport has no default capacity bound and enforces a producer-selected limit", async () => {
  const registry = new UiRegistry(() => true),
    act = vi.fn(async () => {});
  const contribution = {
    id: "example.editor.workbench",
    slot: "yomni.ui.workbench" as const,
    hostRenderer: "editor",
    workbench: { title: "Editor" },
    requiredPermissions: [],
    actions: ["save"],
    act,
    render: async () => ({ title: "Editor", children: [] }),
  };
  registry.register("example.editor", contribution, context.signal);
  const request = {
    id: contribution.id,
    sessionId: "",
    locale: "en",
    action: { id: "save", value: "x".repeat(4001) },
  };
  expect(actionSchema.parse(request.action).value).toHaveLength(4001);
  await registry.request(request, context);
  expect(act).toHaveBeenCalledOnce();
  const limits = { maxValueChars: 10000, timeoutMs: 10000 };
  registry.register(
    "example.editor",
    { ...contribution, id: "example.editor.document", actionLimits: limits },
    context.signal,
  );
  limits.maxValueChars = 2000000;
  await registry.request(
    { ...request, id: "example.editor.document" },
    context,
  );
  expect(act).toHaveBeenCalledTimes(2);
  await expect(
    registry.request(
      {
        ...request,
        id: "example.editor.document",
        action: { id: "save", value: "x".repeat(10001) },
      },
      context,
    ),
  ).rejects.toThrow("declared input limit");
  expect(
    registry
      .list("project")
      .find((item) => item.id === "example.editor.document")?.actionLimits,
  ).toEqual({ maxValueChars: 10000, timeoutMs: 10000 });
  expect(() =>
    actionSchema.parse({ id: "save", value: "x".repeat(32 * 1024 * 1024 + 1) }),
  ).not.toThrow();
});

test("dense data views retain producer-selected budgets without implicit value, depth or character limits", async () => {
  const registry = new UiRegistry(() => true);
  let data: unknown = Array.from({ length: 31000 }, (_, index) => index);
  const contribution = {
    id: "example.graph.workbench",
    slot: "yomni.ui.workbench" as const,
    hostRenderer: "graph",
    workbench: { title: "Graph" },
    requiredPermissions: [],
    render: async () => ({ title: "Graph", data, children: [] }),
  };
  registry.register("example.graph", contribution, context.signal);
  const request = {
    id: contribution.id,
    sessionId: "",
    locale: "en",
  };
  await expect(registry.request(request, context)).resolves.toMatchObject({
    title: "Graph",
  });
  const limits = { maxChars: 6000000, maxValues: 40000 };
  registry.register(
    "example.graph",
    { ...contribution, id: "example.graph.dense", viewLimits: limits },
    context.signal,
  );
  limits.maxValues = 120000;
  await expect(
    registry.request({ ...request, id: "example.graph.dense" }, context),
  ).resolves.toMatchObject({ title: "Graph" });
  data = Array.from({ length: 40001 }, () => 0);
  await expect(
    registry.request({ ...request, id: "example.graph.dense" }, context),
  ).rejects.toThrow("complex");
  data = "x".repeat(5000001);
  await expect(registry.request(request, context)).resolves.toMatchObject({
    title: "Graph",
  });
  await expect(
    registry.request({ ...request, id: "example.graph.dense" }, context),
  ).resolves.toMatchObject({ title: "Graph" });
  data = "x".repeat(6000001);
  await expect(
    registry.request({ ...request, id: "example.graph.dense" }, context),
  ).rejects.toThrow("large");
  data = 0;
  for (let index = 0; index < 17; index++) data = { child: data };
  await expect(
    registry.request({ ...request, id: "example.graph.dense" }, context),
  ).resolves.toMatchObject({ title: "Graph" });
  expect(
    registry.list("project").find((item) => item.id === "example.graph.dense")
      ?.viewLimits,
  ).toEqual({ maxChars: 6000000, maxValues: 40000 });
  expect(() =>
    new UiRegistry(() => true).register(
      "example.graph",
      {
        ...contribution,
        viewLimits: { maxChars: 32 * 1024 * 1024 + 1, maxValues: 30000 },
      },
      context.signal,
    ),
  ).not.toThrow();
  const {
    hostRenderer: _renderer,
    workbench: _workbench,
    ...ordinary
  } = contribution;
  const inline = {
    ...ordinary,
    slot: "yomni.conversation.before-composer" as const,
  };
  expect(() =>
    new UiRegistry(() => true).register(
      "example.graph",
      inline,
      context.signal,
    ),
  ).not.toThrow();
  expect(() =>
    new UiRegistry(() => true).register(
      "example.graph",
      {
        ...inline,
        viewLimits: { maxChars: 5000000, maxValues: 30000 },
      },
      context.signal,
    ),
  ).not.toThrow();
});

test("declarative configuration panels explicitly admit long form submissions", async () => {
  const registry = new UiRegistry(() => true);
  const act = vi.fn(async () => {});
  registry.register(
    "example.config",
    {
      id: "example.config.panel",
      slot: "yomni.ui.panel",
      scope: "project",
      requiredPermissions: [],
      actions: ["save"],
      actionLimits: { maxValueChars: 40000 },
      act,
      render: async () => ({
        title: "Config",
        children: [
          {
            type: "form",
            label: "Save instructions",
            action: "save",
            initialValue: "x".repeat(20000),
            placeholder: "Instructions",
            maxLength: 32000,
            multiline: true,
          },
        ],
      }),
    },
    context.signal,
  );
  const request = {
    id: "example.config.panel",
    sessionId: "",
    projectId: "project",
    locale: "en",
  };
  expect((await registry.request(request, context)).children).toHaveLength(1);
  await registry.request(
    { ...request, action: { id: "save", value: "x".repeat(20000) } },
    context,
  );
  expect(act).toHaveBeenCalledOnce();
});

test("invalid action budgets fail registration while ordinary views can choose their own limits", () => {
  for (const actionLimits of [
    { maxValueChars: -1 },
    { maxValueChars: 0.5 },
    { maxValueChars: 4000, timeoutMs: -1 },
  ]) {
    const registry = new UiRegistry(() => true);
    expect(() =>
      registry.register(
        "example.editor",
        {
          id: "example.editor.workbench",
          slot: "yomni.ui.workbench",
          hostRenderer: "editor",
          workbench: { title: "Editor" },
          requiredPermissions: [],
          actionLimits,
          render: async () => ({ title: "Editor", children: [] }),
        },
        context.signal,
      ),
    ).toThrow();
  }
  expect(() =>
    new UiRegistry(() => true).register(
      "example.editor",
      {
        id: "example.editor.inline",
        slot: "yomni.conversation.before-composer",
        requiredPermissions: [],
        actionLimits: { maxValueChars: 5000 },
        render: async () => ({ title: "Inline", children: [] }),
      },
      context.signal,
    ),
  ).not.toThrow();
});
