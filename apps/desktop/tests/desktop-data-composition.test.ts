import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ToolRegistry } from "@anypal/tool-runtime";
import { AgentPluginRuntime } from "@anypal/agent-host";
import { builtPlugin } from "./built-plugin";
import {
  desktopDataSource,
  DESKTOP_DATA_OWNER,
} from "../src/main/plugins/embedded/desktop-data";

it("admits the desktop data consumer using the shipped record, workflow, content and search owners", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-desktop-data-"));
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async (id) => join(root, id),
  );
  try {
    const owners = [
      "pal.workspace-resources",
      "pal.app-workspaces",
      "pal.conversations",
      "pal.run-state",
      "pal.conversation-workflow",
      "pal.content",
      "pal.history-search",
    ];
    for (const id of owners) runtime.add((await builtPlugin(id)).source);
    runtime.add(desktopDataSource);
    await runtime.reconcile(new Set([...owners, DESKTOP_DATA_OWNER]));
    expect(
      runtime
        .list()
        .filter((entry) => entry.error)
        .map(({ manifest, error }) => ({ id: manifest.id, error })),
    ).toEqual([]);
    expect(runtime.available(DESKTOP_DATA_OWNER)).toBe(true);
    expect(
      await runtime
        .serviceHandle(DESKTOP_DATA_OWNER, "workflowQuery")
        .call("catalog", { args: [] }),
    ).toEqual([]);
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
