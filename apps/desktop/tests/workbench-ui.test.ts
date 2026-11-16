import { it, expect, vi } from "vitest";
import type { PluginUiContribution } from "@yomni/contracts";
import { UiRegistry } from "../../../packages/plugin-host/src/ui-registry";

it("rejects independent frontend workbenches and admits a host renderer with document budgets", async () => {
  const signal = new AbortController().signal;
  const base: PluginUiContribution = {
    id: "example.host.page",
    slot: "yomni.ui.workbench",
    workbench: { title: "Host workbench" },
    requiredPermissions: [],
    render: async () => ({
      title: "Page",
      children: [],
      data: "x".repeat(8000),
    }),
  };
  expect(() =>
    new UiRegistry(() => true).register(
      "example.host",
      { ...base, frontend: "page" },
      signal,
    ),
  ).toThrow("Workbenches must render in the host");
  const registry = new UiRegistry(() => true);
  registry.register(
    "example.host",
    {
      ...base,
      hostRenderer: "page",
      viewLimits: { maxChars: 5000000, maxValues: 30000 },
      actionLimits: { maxValueChars: 32000000 },
    },
    signal,
  );
  expect(registry.list("project")[0]).toMatchObject({ hostRenderer: "page" });
  await expect(
    registry.request(
      { id: base.id, projectId: "project", sessionId: "", locale: "en" },
      { projectId: "project", sessionId: "", runId: "ui", signal },
    ),
  ).resolves.toMatchObject({ data: expect.any(String) });
});

it("discovers independent environment plugins without composer commands and dispatches each owner's actions", async () => {
  const registry = new UiRegistry(() => true);
  const signal = new AbortController().signal;
  const actions = [vi.fn(async () => {}), vi.fn(async () => {})];
  for (const [index, owner] of [
    "example.tree",
    "example.environment",
  ].entries()) {
    registry.register(
      owner,
      {
        id: `${owner}.config`,
        slot: "yomni.composer.environment",
        requiredPermissions: [],
        actions: ["configure"],
        act: actions[index]!,
        render: async () => ({
          title: owner,
          children: [
            {
              type: "configuration-link",
              label: "配置",
              value: owner,
              action: "configure",
              icon: "environment",
            },
          ],
        }),
      },
      signal,
    );
  }
  expect(
    registry
      .list("p")
      .filter((item) => item.slot === "yomni.composer.environment"),
  ).toHaveLength(2);
  await registry.request(
    {
      id: "example.environment.config",
      sessionId: "",
      projectId: "p",
      locale: "zh-CN",
      action: { id: "configure" },
    },
    { projectId: "p", sessionId: "", runId: "ui", signal },
  );
  expect(actions[1]).toHaveBeenCalledOnce();
  expect(actions[0]).not.toHaveBeenCalled();
});

it("validates a portable select control and keeps its action plugin-owned", async () => {
  const registry = new UiRegistry(() => true);
  const selected = {
    type: "select" as const,
    label: "模型",
    action: "choose",
    context: "step-1",
    value: "default",
    options: [
      { label: "默认", value: "default" },
      { label: "模型 A", value: "model-a" },
    ],
  };
  let node: typeof selected = selected;
  const act = vi.fn(async () => {});
  const context = {
    sessionId: "",
    projectId: "p",
    runId: "ui",
    signal: new AbortController().signal,
  };
  registry.register(
    "example.workflow",
    {
      id: "example.workflow.card",
      slot: "yomni.ui.workbench",
      workbench: { title: "Workflow" },
      requiredPermissions: [],
      actions: ["choose"],
      act,
      render: async () => ({ title: "Workflow", children: [node] }),
    },
    context.signal,
  );
  const request = {
    id: "example.workflow.card",
    sessionId: "",
    projectId: "p",
    locale: "zh-CN",
  };
  expect((await registry.request(request, context)).children[0]).toEqual(
    selected,
  );
  node = { ...selected, value: "forged" };
  await expect(registry.request(request, context)).rejects.toThrow(
    "Selected option",
  );
  node = { ...selected, options: [selected.options[0]!, selected.options[0]!] };
  await expect(registry.request(request, context)).rejects.toThrow(
    "Selected option",
  );
});

it.each(["draftStageAction", "draftReferencesAction"] as const)(
  "%s requires an explicitly declared authorized native-composer storage action",
  async (actionKey) => {
    let enabled = true;
    const registry = new UiRegistry(() => enabled),
      signal = new AbortController().signal;
    const act = vi.fn(async () => {});
    const contribution: PluginUiContribution = {
      id: "example.canvas.workbench",
      slot: "yomni.ui.workbench",
      hostRenderer: "graph",
      workbench: { title: "Canvas" },
      requiredPermissions: [
        "yomni.history.read",
        "yomni.models.generate",
        "yomni.storage.write",
      ],
      conversationView: {
        title: "Canvas",
        placement: "workbench",
        nativeRequests: true,
        nativeComposer: true,
        draftStageAction: "stage",
      },
      actions: ["stage"],
      act,
      render: async () => ({ title: "Canvas", children: [] }),
    };
    delete contribution.conversationView!.draftStageAction;
    contribution.conversationView![actionKey] = "stage";
    registry.register("example.canvas", contribution, signal);
    expect(registry.list("p")[0]!.conversationView![actionKey]).toBe("stage");
    const withoutAct = { ...contribution };
    delete withoutAct.act;
    for (const invalid of [
      { ...contribution, actions: [] },
      withoutAct,
      {
        ...contribution,
        requiredPermissions: [
          "yomni.history.read",
          "yomni.models.generate",
        ] as PluginUiContribution["requiredPermissions"],
      },
      {
        ...contribution,
        conversationView: {
          ...contribution.conversationView!,
          nativeComposer: false,
        },
      },
    ]) {
      expect(() =>
        new UiRegistry(() => true).register("example.canvas", invalid, signal),
      ).toThrow(
        actionKey === "draftStageAction"
          ? "Draft staging requires"
          : "Draft references require",
      );
    }
    enabled = false;
    await expect(
      registry.request(
        {
          id: contribution.id,
          projectId: "p",
          sessionId: "",
          locale: "en",
          action: { id: "stage", value: "{}" },
        },
        { projectId: "p", sessionId: "", runId: "ui", signal },
      ),
    ).rejects.toThrow();
    expect(act).not.toHaveBeenCalled();
  },
);

it("follow-up staging is explicit and requires native reference synchronization", async () => {
  const signal = new AbortController().signal;
  const contribution: PluginUiContribution = {
    id: "example.canvas.workbench",
    slot: "yomni.ui.workbench",
    hostRenderer: "graph",
    workbench: { title: "Canvas" },
    requiredPermissions: [
      "yomni.history.read",
      "yomni.models.generate",
      "yomni.storage.write",
    ],
    conversationView: {
      title: "Canvas",
      placement: "workbench",
      nativeRequests: true,
      nativeComposer: true,
      followupStageAction: "followup",
      draftReferencesAction: "sync",
    },
    actions: ["followup", "sync"],
    act: async () => {},
    render: async () => ({ title: "Canvas", children: [] }),
  };
  const registry = new UiRegistry(() => true);
  registry.register("example.canvas", contribution, signal);
  expect(registry.list("p")[0]!.conversationView!.followupStageAction).toBe(
    "followup",
  );
  const metadata = { ...contribution.conversationView! };
  delete metadata.draftReferencesAction;
  for (const invalid of [
    { ...contribution, conversationView: metadata },
    { ...contribution, actions: ["sync"] },
    {
      ...contribution,
      conversationView: {
        ...contribution.conversationView!,
        nativeComposer: false,
      },
    },
    {
      ...contribution,
      requiredPermissions: [
        "yomni.history.read",
        "yomni.models.generate",
      ] as PluginUiContribution["requiredPermissions"],
    },
  ])
    expect(() =>
      new UiRegistry(() => true).register("example.canvas", invalid, signal),
    ).toThrow(/require/);
  const legacy = { ...contribution.conversationView! };
  delete legacy.followupStageAction;
  const legacyRegistry = new UiRegistry(() => true);
  legacyRegistry.register(
    "example.canvas",
    { ...contribution, conversationView: legacy },
    signal,
  );
  expect(
    legacyRegistry.list("p")[0]!.conversationView!.followupStageAction,
  ).toBeUndefined();
});

it("workbench metadata is validated and unavailable contributions cannot render", async () => {
  let enabled = true;
  const registry = new UiRegistry(() => enabled);
  const context = {
    projectId: "p",
    sessionId: "",
    runId: "ui",
    signal: new AbortController().signal,
  };
  const contribution = {
    id: "example.tasks.home",
    slot: "yomni.ui.workbench" as const,
    workbench: { title: "Tasks", icon: "clock" as const, order: 10 },
    requiredPermissions: [],
    render: async () => ({ title: "Tasks", children: [] }),
  };
  registry.register("example.tasks", contribution, context.signal);
  expect(registry.list("p")[0]?.workbench).toEqual(contribution.workbench);
  expect(() =>
    new UiRegistry(() => true).register(
      "example.tasks",
      { ...contribution, workbench: { title: "" } },
      context.signal,
    ),
  ).toThrow();
  expect(() =>
    new UiRegistry(() => true).register(
      "example.tasks",
      { ...contribution, slot: "yomni.ui.panel" },
      context.signal,
    ),
  ).toThrow();
  await expect(
    registry.request(
      { id: contribution.id, projectId: "p", sessionId: "", locale: "en" },
      context,
    ),
  ).resolves.toMatchObject({ title: "Tasks" });
  enabled = false;
  expect(registry.list("p")).toHaveLength(0);
  await expect(
    registry.request(
      { id: contribution.id, projectId: "p", sessionId: "", locale: "en" },
      context,
    ),
  ).rejects.toThrow();
});

it("consumed graph references require the declared sync action, unique pinned identities and owning plugin scope", async () => {
  const signal = new AbortController().signal;
  const context = { projectId: "p", sessionId: "", runId: "ui", signal };
  const reference = {
    providerId: "example.canvas.nodes",
    resourceId: "a",
    revision: "body-a",
  };
  let consumed = [reference];
  const contribution: PluginUiContribution = {
    id: "example.canvas.workbench",
    slot: "yomni.ui.workbench",
    hostRenderer: "graph",
    workbench: { title: "Canvas" },
    requiredPermissions: [
      "yomni.history.read",
      "yomni.models.generate",
      "yomni.storage.write",
    ],
    conversationView: {
      title: "Canvas",
      placement: "workbench",
      nativeRequests: true,
      nativeComposer: true,
      draftReferencesAction: "sync",
    },
    actions: ["sync"],
    act: async () => {},
    render: async () => ({
      title: "Canvas",
      children: [],
      conversationView: {
        hasContent: true,
        workspaceKey: "canvas",
        composerDrafts: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            revision: 1,
            reference: {
              providerId: "example.canvas.drafts",
              resourceId: "draft",
              title: "Draft",
            },
            consumedReferences: consumed,
          },
        ],
      },
    }),
  };
  const registry = new UiRegistry(() => true);
  registry.register("example.canvas", contribution, signal);
  const request = {
    id: contribution.id,
    projectId: "p",
    sessionId: "",
    locale: "en",
  };
  expect(
    (await registry.request(request, context)).conversationView
      ?.composerDrafts?.[0]?.consumedReferences,
  ).toEqual([reference]);
  for (const invalid of [
    [{ ...reference, providerId: "foreign.nodes" }],
    [reference, reference],
    [{ ...reference, revision: "" }],
  ]) {
    consumed = invalid;
    await expect(registry.request(request, context)).rejects.toThrow();
  }
  consumed = Array.from({ length: 40 }, (_, i) => ({
    ...reference,
    resourceId: `a-${i}`,
  }));
  expect(
    (await registry.request(request, context)).conversationView
      ?.composerDrafts?.[0]?.consumedReferences,
  ).toEqual(consumed);
  consumed = [reference];
  const undeclared = new UiRegistry(() => true);
  const metadata = { ...contribution.conversationView! };
  delete metadata.draftReferencesAction;
  undeclared.register(
    "example.canvas",
    { ...contribution, conversationView: metadata },
    signal,
  );
  await expect(undeclared.request(request, context)).rejects.toThrow(
    "declared plugin scope",
  );
});
