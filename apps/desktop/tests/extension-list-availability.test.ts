import { expect, it, vi } from "vitest";
import { ExtensionTools } from "../src/main/extensions/extension-tools";

it("lists available skills by default and permits explicit management of disabled skills", async () => {
  const skills = [
    {
      manifest: { kind: "skill", id: "enabled" },
      enabled: true,
      state: "active",
    },
    {
      manifest: { kind: "skill", id: "disabled" },
      enabled: false,
      state: "active",
    },
    {
      manifest: { kind: "skill", id: "broken" },
      enabled: true,
      state: "error",
    },
  ];
  const listForTools = vi.fn(async () => []);
  const tools = Object.assign(Object.create(ExtensionTools.prototype), {
    plugins: { list: () => ({ plugins: skills }) },
    mcp: { listForTools },
  }) as ExtensionTools;
  const context = { projectId: "project", sessionId: "session" } as Parameters<
    ExtensionTools["execute"]
  >[1];
  expect(await tools.execute({ action: "list" }, context)).toEqual({
    skills: [skills[0]],
    mcp: [],
  });
  expect(
    await tools.execute({ action: "list", includeDisabled: true }, context),
  ).toEqual({ skills, mcp: [] });
  expect(listForTools).toHaveBeenCalledTimes(2);
  expect(listForTools).toHaveBeenLastCalledWith({
    projectId: context.projectId,
    sessionId: context.sessionId,
  });
});
