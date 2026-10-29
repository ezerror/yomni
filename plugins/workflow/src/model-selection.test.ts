import { expect, it, vi } from "vitest";
import type {
  ModelSelection,
  PluginContext,
  ScheduledRunTarget,
} from "@anypal/contracts";
import manifest from "../pal-manifest.json";
import { normalizeGraph } from "./graph";
import {
  normalizeWorkflowNodeSelections,
  resolveWorkflowNodeSelection,
  type WorkflowModelOption,
} from "./model-selection";
import { WorkflowRunner } from "./runner";
import type { FlowRecord, WorkflowStore } from "./store";

const base: ModelSelection = {
  profileId: "profile",
  model: "base",
  reasoningEffort: "high",
};
const models: readonly WorkflowModelOption[] = [
  {
    profileId: "profile",
    name: "Local",
    models: [
      "base",
      "only-none",
      "only-default",
      "only-max",
      "mixed",
      "compatible",
      "empty",
    ],
    efforts: {
      base: ["medium", "high"],
      "only-none": ["none"],
      "only-default": ["default"],
      "only-max": ["max"],
      mixed: ["low", "max"],
      compatible: ["low", "high"],
      empty: [],
    },
    defaultEfforts: {
      base: "high",
      "only-none": "none",
      "only-default": "default",
      "only-max": "max",
      mixed: "max",
      compatible: "low",
    },
  },
];
const graph = (
  model: string,
  reasoningEffort?: ModelSelection["reasoningEffort"],
  executor?: { source: string; id: string },
) =>
  normalizeGraph({
    nodes: [
      {
        id: "manual",
        label: "Manual",
        kind: "trigger",
        trigger: { type: "manual" },
      },
      {
        id: "work",
        label: "Work",
        prompt: "Complete the task",
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(executor ? { executor } : {}),
      },
    ],
    edges: [{ source: "manual", target: "work" }],
  });

it.each([
  ["only-none", "none"],
  ["only-default", "default"],
  ["only-max", "max"],
  ["mixed", "max"],
  ["compatible", "high"],
] as const)(
  "resolves inherited high for %s from its real efforts and configured default",
  (model, expected) => {
    expect(
      resolveWorkflowNodeSelection(base, { model }, models).reasoningEffort,
    ).toBe(expected);
  },
);

it("preserves a compatible explicit effort and falls back to the allowed first item when no valid default exists", () => {
  expect(
    resolveWorkflowNodeSelection(
      base,
      { model: "mixed", reasoningEffort: "low" },
      models,
    ).reasoningEffort,
  ).toBe("low");
  expect(
    resolveWorkflowNodeSelection(base, { model: "mixed" }, [
      { ...models[0]!, defaultEfforts: { mixed: "high" } },
    ]).reasoningEffort,
  ).toBe("low");
});

it("rejects unavailable profiles, models and empty effort sets without replacing their identity", () => {
  expect(() =>
    resolveWorkflowNodeSelection(base, { profileId: "missing" }, models),
  ).toThrow(/available model/);
  expect(() =>
    resolveWorkflowNodeSelection(base, { model: "missing" }, models),
  ).toThrow(/available model/);
  expect(() =>
    resolveWorkflowNodeSelection(base, { model: "empty" }, models),
  ).toThrow(/options.*unavailable/);
});

it("ignores per-node model and effort overrides in shared conversations", () => {
  expect(
    resolveWorkflowNodeSelection(
      base,
      { model: "only-none", reasoningEffort: "none" },
      models,
      "shared",
    ),
  ).toEqual(base);
});

it.each(["none", "default", "max"] as const)(
  "preserves %s through graph validation, saves and the tool schema",
  (effort) => {
    const configured = graph(`only-${effort}`, effort);
    expect(
      normalizeWorkflowNodeSelections(configured, base, models, "handoff")
        .nodes[1]?.reasoningEffort,
    ).toBe(effort);
    expect(
      manifest.tools[0]!.inputSchema.properties.nodes!.items.properties
        .reasoningEffort.enum,
    ).toContain(effort);
  },
);

it("repairs explicit incompatible values on save while keeping inherited settings implicit", () => {
  const configured = graph("only-none", "high");
  expect(
    normalizeWorkflowNodeSelections(configured, base, models, "handoff")
      .nodes[1]?.reasoningEffort,
  ).toBe("none");
  expect(configured.nodes[1]?.reasoningEffort).toBe("high");
  expect(
    normalizeWorkflowNodeSelections(graph("only-none"), base, models, "handoff")
      .nodes[1]?.reasoningEffort,
  ).toBeUndefined();
});

it.each(["none", "default", "max"] as const)(
  "starts a changed node model with compatible %s effort",
  async (effort) => {
    const executor =
      effort === "max"
        ? { source: "agents", id: "configured-agent" }
        : undefined;
    let record: FlowRecord = {
      id: "flow",
      projectId: "project",
      parentSessionId: "",
      taskId: "definition",
      graph: graph(`only-${effort}`, undefined, executor),
      selection: base,
      contextMode: "handoff",
      status: "draft",
      nodes: { manual: { status: "pending" }, work: { status: "pending" } },
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const prepare = vi.fn(async (target: ScheduledRunTarget) => {
      expect(models[0]!.efforts![target.selection.model]).toContain(
        target.selection.reasoningEffort,
      );
      return { ...target, sessionId: "child" };
    });
    const start = vi.fn(
      async (
        _target: ScheduledRunTarget,
        _prompt: string,
        _signal: AbortSignal,
        _options?: { executor?: { source: string; id: string } },
      ) => ({ runId: "run" }),
    );
    const host = {
      signal: new AbortController().signal,
      scheduling: {
        options: async () => ({ conversations: [], models }),
        prepare,
        start,
        snapshot: async () => ({
          outcome: "completed",
          text: "<handoff>Done</handoff>",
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
    expect(record.nodes.work?.target?.selection).toMatchObject({
      model: `only-${effort}`,
      reasoningEffort: effort,
    });
    expect(start.mock.calls[0]?.[3]).toEqual(
      executor ? { executor } : undefined,
    );
    // Only the stable executor reference is sent. Its configured model policy remains host-owned.
    if (executor)
      expect(Object.keys(start.mock.calls[0]![3]!)).toEqual(["executor"]);
  },
);
