import { it, expect } from "vitest";

import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import { ToolRegistry } from "@modera/agent-host";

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
  const execute = tools.get("skills_execute")!.contribution.execute;
  const context = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  try {
    expect(
      await execute({ action: "read", skillId: "dependent" }, context),
    ).toMatchObject({ instructions: "current repair" });
    valid = false;
    await expect(
      execute({ action: "read", skillId: "dependent" }, context),
    ).rejects.toThrow("source unavailable or stale");
    valid = true;
    await expect(
      execute(
        { action: "read", skillId: "dependent" },
        { ...context, projectId: "other" },
      ),
    ).rejects.toThrow("source unavailable or stale");
    enabled = false;
    await expect(
      execute({ action: "read", skillId: "dependent" }, context),
    ).rejects.toThrow("source unavailable or stale");
    expect(reads).toBe(1);
  } finally {
    await runtime.close();
  }
});
