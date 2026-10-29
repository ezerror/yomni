import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type {
  ModelSelection,
  PluginContext,
  ScheduledRunTarget,
  ToolContext,
} from "@anypal/contracts";
import manifest from "../pal-manifest.json";
import { normalizeGraph } from "./graph";
import {
  normalizeWorkflowNodeSelections,
  resolveWorkflowNodeSelection,
  type WorkflowModelOption,
} from "./model-selection";
import { WorkflowRunner } from "./runner";
import { WorkflowService } from "./service";
import { StreamingWorkflowPreview } from "./stream-preview";
import { WorkflowStore, type FlowRecord } from "./store";

const models: readonly WorkflowModelOption[] = [
  {
    profileId: "cli",
    name: "Native CLI",
    models: ["A", "B", "low-only", "empty"],
    efforts: { A: [], B: [], empty: [] },
    cliReasoningOptions: {
      A: [
        "low",
        "high",
        "xhigh",
        "default",
        "max",
        "custom native id",
        "inherit",
        "follow-cli",
      ].map((id) => ({ id, label: `Native ${id}` })),
      B: [{ id: "high", label: "Native high" }],
      "low-only": [{ id: "low", label: "Native low" }],
      empty: [],
    },
  },
  {
    profileId: "api",
    name: "API",
    models: ["api-model", "api-default"],
    efforts: { "api-model": ["high"], "api-default": ["default"] },
    defaultEfforts: { "api-model": "high", "api-default": "default" },
  },
];
const base: ModelSelection = {
  profileId: "cli",
  model: "A",
  reasoningEffort: "none",
  cliReasoning: "low",
};
const graph = (node = {}) =>
  normalizeGraph({
    nodes: [
      {
        id: "manual",
        label: "Manual",
        kind: "trigger",
        trigger: { type: "manual" },
      },
      { id: "work", label: "Work", prompt: "Complete the task", ...node },
    ],
    edges: [{ source: "manual", target: "work" }],
  });

it.each(["custom native id", ""])(
  "preserves native value %s in the streaming tool preview",
  (id) => {
    const context = {
      runId: "run",
      sessionId: "session",
      toolCallId: "call",
      signal: new AbortController().signal,
    } as ToolContext;
    expect(
      new StreamingWorkflowPreview().accept(
        JSON.stringify({
          nodes: [{ id: "work", label: "Work", cliReasoning: id }],
        }),
        context,
      )?.data?.workflowGraph,
    ).toMatchObject({ nodes: [{ cliReasoning: id }] });
  },
);

it.each(["default", "max", "custom native id", "inherit", "follow-cli"])(
  "keeps explicit native %s distinct from Follow CLI",
  (id) => {
    expect(
      resolveWorkflowNodeSelection(base, { cliReasoning: id }, models)
        .cliReasoning,
    ).toBe(id);
    expect(
      normalizeGraph(graph({ cliReasoning: id })).nodes[1]?.cliReasoning,
    ).toBe(id);
    expect(
      manifest.tools[0]!.inputSchema.properties.nodes!.items.properties
        .cliReasoning.type,
    ).toBe("string");
  },
);

it("distinguishes workflow inheritance, explicit Follow CLI and native IDs after model changes", () => {
  expect(resolveWorkflowNodeSelection(base, {}, models).cliReasoning).toBe(
    "low",
  );
  expect(
    resolveWorkflowNodeSelection(base, { cliReasoning: "" }, models),
  ).not.toHaveProperty("cliReasoning");
  expect(
    resolveWorkflowNodeSelection(base, { model: "B" }, models),
  ).not.toHaveProperty("cliReasoning");
  expect(
    resolveWorkflowNodeSelection(base, { model: "empty" }, models),
  ).toEqual({ profileId: "cli", model: "empty", reasoningEffort: "none" });
  expect(
    resolveWorkflowNodeSelection(base, { cliReasoning: "missing" }, models),
  ).not.toHaveProperty("cliReasoning");
});

it.each(["default", "high"] as const)(
  "does not turn an API node's %s grade into a native override when the workflow switches to CLI",
  (reasoningEffort) => {
    const configured = graph({ reasoningEffort });
    const { cliReasoning: _native, ...followCli } = base;
    const selections: ModelSelection[] = [
      followCli,
      { ...base, cliReasoning: "max" },
    ];
    for (const selection of selections) {
      expect(
        resolveWorkflowNodeSelection(selection, configured.nodes[1]!, models)
          .cliReasoning,
      ).toBe(selection.cliReasoning);
      const persisted = JSON.parse(
        JSON.stringify(
          normalizeWorkflowNodeSelections(
            configured,
            selection,
            models,
            "handoff",
          ),
        ),
      );
      expect(persisted.nodes[1]).not.toHaveProperty("reasoningEffort");
      expect(persisted.nodes[1]).not.toHaveProperty("cliReasoning");
      expect(
        resolveWorkflowNodeSelection(
          { ...base, cliReasoning: "xhigh" },
          persisted.nodes[1],
          models,
        ).cliReasoning,
      ).toBe("xhigh");
    }
    expect(configured.nodes[1]?.reasoningEffort).toBe(reasoningEffort);
    const independent = graph({
      profileId: "api",
      model: reasoningEffort === "default" ? "api-default" : "api-model",
      reasoningEffort,
    });
    expect(
      normalizeWorkflowNodeSelections(independent, base, models, "handoff")
        .nodes[1]?.reasoningEffort,
    ).toBe(reasoningEffort);
  },
);

it("ignores API reasoning grades when resolving native inheritance and explicit Follow CLI", () => {
  expect(
    resolveWorkflowNodeSelection(base, { reasoningEffort: "default" }, models)
      .cliReasoning,
  ).toBe("low");
  expect(
    resolveWorkflowNodeSelection(
      base,
      { model: "B", reasoningEffort: "xhigh" },
      models,
    ),
  ).not.toHaveProperty("cliReasoning");
  expect(
    resolveWorkflowNodeSelection(
      base,
      { model: "low-only", reasoningEffort: "xhigh" },
      models,
    ).cliReasoning,
  ).toBe("low");
  expect(
    resolveWorkflowNodeSelection(
      base,
      { cliReasoning: "", reasoningEffort: "max" },
      models,
    ),
  ).not.toHaveProperty("cliReasoning");
});

it.each(["max", ""])(
  "cleans inactive API grades without changing explicit native value %s",
  (cliReasoning) => {
    const configured = graph({ reasoningEffort: "default", cliReasoning });
    const normalized = normalizeWorkflowNodeSelections(
      configured,
      base,
      models,
      "handoff",
    );
    expect(normalized.nodes[1]).not.toHaveProperty("reasoningEffort");
    expect(normalized.nodes[1]?.cliReasoning).toBe(cliReasoning);
    expect(
      resolveWorkflowNodeSelection(base, normalized.nodes[1]!, models)
        .cliReasoning,
    ).toBe(cliReasoning || undefined);
    expect(
      normalizeWorkflowNodeSelections(configured, base, models, "shared")
        .nodes[1],
    ).toEqual(configured.nodes[1]);
  },
);

it("clears native state on API selections and does not guess a native ID from an inherited API grade", () => {
  const api = resolveWorkflowNodeSelection(
    base,
    { profileId: "api", model: "api-model" },
    models,
  );
  expect(api).toEqual({
    profileId: "api",
    model: "api-model",
    reasoningEffort: "high",
  });
  expect(
    resolveWorkflowNodeSelection(api, { profileId: "cli", model: "A" }, models),
  ).toEqual({ profileId: "cli", model: "A", reasoningEffort: "none" });
  expect(
    normalizeWorkflowNodeSelections(
      graph({ profileId: "api", model: "api-model", cliReasoning: "max" }),
      base,
      models,
      "handoff",
    ).nodes[1],
  ).not.toHaveProperty("cliReasoning");
});

it("keeps node inheritance implicit, persists explicit Follow CLI and ignores shared node overrides", () => {
  expect(
    normalizeWorkflowNodeSelections(graph(), base, models, "handoff").nodes[1],
  ).not.toHaveProperty("cliReasoning");
  expect(
    normalizeWorkflowNodeSelections(
      graph({ cliReasoning: "" }),
      base,
      models,
      "handoff",
    ).nodes[1]?.cliReasoning,
  ).toBe("");
  expect(
    normalizeWorkflowNodeSelections(
      graph({ reasoningEffort: "max" }),
      base,
      models,
      "handoff",
    ).nodes[1],
  ).not.toHaveProperty("cliReasoning");
  expect(
    resolveWorkflowNodeSelection(
      base,
      { profileId: "api", model: "api-model", cliReasoning: "max" },
      models,
      "shared",
    ),
  ).toEqual(base);
  const inactive = graph({
    profileId: "cli",
    model: "A",
    cliReasoning: "custom native id",
  });
  const apiBase: ModelSelection = {
    profileId: "api",
    model: "api-model",
    reasoningEffort: "high",
  };
  expect(
    normalizeWorkflowNodeSelections(inactive, apiBase, models, "shared")
      .nodes[1]?.cliReasoning,
  ).toBe("custom native id");
});

it("normalizes global selections before target validation and preserves global/node native choices across reopening", async () => {
  const storagePath = await mkdtemp(join(tmpdir(), "pal-workflow-cli-"));
  const signal = new AbortController().signal;
  const target = vi.fn(
    async (projectId: string, sessionId: string, selection: ModelSelection) => {
      expect(selection.cliReasoning).not.toBe("");
      if (selection.profileId === "api")
        expect(selection).not.toHaveProperty("cliReasoning");
      else
        expect(
          selection.cliReasoning === undefined ||
            models[0]!.cliReasoningOptions!.A!.some(
              (option) => option.id === selection.cliReasoning,
            ),
        ).toBe(true);
      return { projectId, sessionId, selection };
    },
  );
  const host = {
    storagePath,
    signal,
    scheduling: {
      options: async () => ({ conversations: [], models }),
      target,
    },
  } as unknown as PluginContext;
  const context = {
    projectId: "project",
    sessionId: "",
    signal,
  } as ToolContext;
  const service = new WorkflowService(host);
  try {
    await service.initialize();
    const saved = (await service.act(
      {
        action: "createWorkflow",
        value: JSON.stringify({
          title: "Native",
          graph: graph({ cliReasoning: "max" }),
          selection: { ...base, cliReasoning: "default" },
        }),
      },
      context,
    )) as { id: string };
    const reopened = new WorkflowStore(storagePath);
    await reopened.load();
    expect(reopened.workflow(saved.id)?.selection.cliReasoning).toBe("default");
    expect(reopened.workflow(saved.id)?.graph.nodes[1]?.cliReasoning).toBe(
      "max",
    );
    await service.act(
      {
        action: "updateWorkflow",
        value: JSON.stringify({
          workflowId: saved.id,
          title: "API",
          graph: graph({ cliReasoning: "max" }),
          selection: {
            profileId: "api",
            model: "api-model",
            reasoningEffort: "high",
            cliReasoning: "default",
          },
        }),
      },
      context,
    );
    expect(service.store.workflow(saved.id)?.selection).not.toHaveProperty(
      "cliReasoning",
    );
    expect(service.store.workflow(saved.id)?.graph.nodes[1]).not.toHaveProperty(
      "cliReasoning",
    );
    await service.act(
      {
        action: "updateWorkflow",
        value: JSON.stringify({
          workflowId: saved.id,
          title: "Native",
          graph: graph({ cliReasoning: "" }),
          selection: { ...base, model: "B" },
        }),
      },
      context,
    );
    expect(service.store.workflow(saved.id)?.selection).not.toHaveProperty(
      "cliReasoning",
    );
    expect(service.store.workflow(saved.id)?.graph.nodes[1]?.cliReasoning).toBe(
      "",
    );
  } finally {
    service.dispose();
    await rm(storagePath, { recursive: true, force: true });
  }
});

it.each(["default", "max", "custom native id", ""])(
  "passes native %s through runner targets without leaking the node sentinel",
  async (id) => {
    let record: FlowRecord = {
      id: "flow",
      projectId: "project",
      parentSessionId: "",
      graph: graph({ cliReasoning: id }),
      selection: base,
      contextMode: "handoff",
      status: "draft",
      nodes: { manual: { status: "pending" }, work: { status: "pending" } },
      createdAt: "now",
      updatedAt: "now",
    };
    const prepare = vi.fn(async (target: ScheduledRunTarget) => ({
      ...target,
      sessionId: "child",
    }));
    const start = vi.fn(async (_target: ScheduledRunTarget) => ({
      runId: "run",
    }));
    const host = {
      signal: new AbortController().signal,
      scheduling: {
        options: async () => ({ conversations: [], models }),
        prepare,
        start,
        snapshot: async () => ({
          outcome: "completed",
          text: "Done",
          tools: [],
        }),
      },
    } as unknown as PluginContext;
    const store = {
      flow: () => structuredClone(record),
      saveFlow: async (value: FlowRecord) => {
        record = structuredClone(value);
      },
    } as unknown as WorkflowStore;
    expect(
      (await new WorkflowRunner(host, store).run("flow", host.signal)).success,
    ).toBe(true);
    expect(start.mock.calls[0]![0].selection.cliReasoning).toBe(
      id || undefined,
    );
  },
);
