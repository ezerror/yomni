import { expect, it } from "vitest";
import { ToolRegistry, ToolExecutor } from "@yomni/tool-runtime";

it("evaluates declared workspace effects for arbitrary owners and retains capture on unknown or failed evaluation", () => {
  const registry = new ToolRegistry();
  let enabled = true;
  registry.addAvailabilityFilter(() => enabled);
  const executor = new ToolExecutor(
    registry,
    async () => true,
    new Set(["yomni.process.spawn"]),
  );
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  const definition = {
    id: "example_probe",
    title: "Probe",
    description: "Probe",
    requiredPermissions: ["yomni.process.spawn"],
    inputSchema: { type: "object" },
    workspaceEffects: "input" as const,
  };
  expect(() =>
    registry.register("example.any-owner", {
      definition,
      execute: async () => ({}),
    }),
  ).toThrow("declared evaluator");
  registry.register("example.any-owner", {
    definition,
    execute: async () => ({}),
    hasWorkspaceEffects(input) {
      if ((input as { fail?: boolean }).fail) throw new Error("Unavailable");
      return (input as { writes?: boolean }).writes !== false;
    },
  });
  expect(
    executor.hasWorkspaceEffects(definition.id, { writes: false }, context),
  ).toBe(false);
  expect(
    executor.hasWorkspaceEffects(definition.id, { writes: true }, context),
  ).toBe(true);
  expect(
    executor.hasWorkspaceEffects(definition.id, { fail: true }, context),
  ).toBe(true);
  expect(executor.hasWorkspaceEffects("unknown", {}, context)).toBe(true);
  enabled = false;
  expect(
    executor.hasWorkspaceEffects(definition.id, { writes: false }, context),
  ).toBe(true);
});
