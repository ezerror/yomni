import { it, expect } from "vitest";
import { UiRegistry } from "../packages/plugin-host/src/ui-registry";

it("workbench metadata is validated and unavailable contributions cannot render", async () => {
  let enabled = true;
  const registry = new UiRegistry(() => enabled);
  const context = { projectId: "p", sessionId: "", runId: "ui", signal: new AbortController().signal };
  const contribution = { id: "example.tasks.home", slot: "workbench" as const, workbench: { title: "Tasks", icon: "clock" as const, order: 10 }, requiredPermissions: [], render: async () => ({ title: "Tasks", children: [] }) };
  registry.register("example.tasks", contribution, context.signal);
  expect(registry.list("p")[0]?.workbench).toEqual(contribution.workbench);
  expect(() => new UiRegistry(() => true).register("example.tasks", { ...contribution, workbench: { title: "" } }, context.signal)).toThrow();
  expect(() => new UiRegistry(() => true).register("example.tasks", { ...contribution, slot: "panel" }, context.signal)).toThrow();
  await expect(registry.request({ id: contribution.id, projectId: "p", sessionId: "", locale: "en" }, context)).resolves.toMatchObject({ title: "Tasks" });
  enabled = false;
  expect(registry.list("p")).toHaveLength(0);
  await expect(registry.request({ id: contribution.id, projectId: "p", sessionId: "", locale: "en" }, context)).rejects.toThrow();
});
