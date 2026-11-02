import { it, expect } from "vitest";

import { AgentPluginRuntime as PluginRuntime } from "@anypal/agent-host";
import { ToolRegistry } from "@anypal/tool-runtime";
import { ToolExecutor } from "@anypal/tool-runtime";

it("blocks loading dependent skill instructions after source invalidation or provider disable", async () => {
  const tools = new ToolRegistry();
  let valid = true;
  let enabled = true;
  let reads = 0;
  const runtime = new PluginRuntime(
    tools,
    (owner) => owner !== "source" || enabled,
    async () => "unused",
  );
  runtime.add({
    manifest: {
      declarations: {},
      id: "source",
      name: "source",
      version: "1.0.0",
      apiVersion: 1,
      main: "index.cjs",
      permissions: [],
      contributions: ["validateSkillSource"],
    },
    load: async () => ({
      activate: async () => ({
        validateSkillSource: async (reference, context) =>
          reference === "revision:2" && context.projectId === "p" && valid,
      }),
    }),
  });
  const skill = {
    id: "dependent",
    name: "repair",
    description: "repair",
    sourceValidation: { pluginId: "source", reference: "revision:2" },
  };
  runtime.add({
    manifest: {
      declarations: {},
      id: "dependent",
      name: "dependent",
      version: "1.0.0",
      apiVersion: 1,
      main: "index.cjs",
      permissions: [],
      skills: [skill],
    },
    load: async () => ({
      activate: async () => ({
        skills: [
          {
            ...skill,
            read: async () => {
              reads++;
              return "current repair";
            },
          },
        ],
      }),
    }),
  });
  await runtime.reconcile(new Set(["source", "dependent"]));
  const execute = tools.get("skill_execute")!.contribution.execute;
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  try {
    expect(await execute({ skill: "dependent" }, context)).toContain(
      "current repair",
    );
    valid = false;
    await expect(execute({ skill: "dependent" }, context)).rejects.toThrow(
      "Skill unavailable",
    );
    await runtime.skills.prepare(context);
    expect(
      new ToolExecutor(tools, async () => true).definitions(context),
    ).toEqual([]);
    valid = true;
    await runtime.skills.prepare(context);
    expect(
      new ToolExecutor(tools, async () => true).definitions(context),
    ).toHaveLength(1);
    await expect(
      execute({ skill: "dependent" }, { ...context, projectId: "other" }),
    ).rejects.toThrow("Skill unavailable");
    enabled = false;
    await expect(execute({ skill: "dependent" }, context)).rejects.toThrow(
      "Skill unavailable",
    );
    expect(reads).toBe(1);
  } finally {
    await runtime.close();
  }
});
