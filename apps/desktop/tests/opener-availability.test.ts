import { ExecutionResources } from "../src/main/services/execution-resources";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { ToolRegistry } from "@anypal/agent-host";
import type { PluginSource } from "@anypal/plugin-host";
import { PluginService } from "../src/main/plugins/plugin-service";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const builtin: PluginSource = {
  manifest: {
    declarations: {},
    apiVersion: 1,
    id: "test.opener",
    name: "Opener",
    version: "1.0.0",
    main: "index.cjs",
    permissions: ["pal.process.spawn"],
    contributions: ["openers"],
  },
  load: async () => ({
    activate: async () => ({
      openers: [
        {
          id: "test.opener.editor",
          label: "Editor",
          available: async () => true,
          open: async () => {},
        },
      ],
    }),
  }),
};

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pal-opener-availability-"));
  roots.push(root);
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    new ToolRegistry(),
    [builtin],
    {
      workspaces: new ExecutionResources(() =>
        ["project-a", "project-b"].map((id) => ({
          id,
          path: join(root, id),
        })),
      ),
    },
  );
  await service.initialize();
  return { root, service };
}

describe("opener availability scope", () => {
  it("lists openers when the plugin is enabled for the queried project", async () => {
    const { service } = await setup();
    await service.setEnabled("test.opener", true);
    expect(service.list("project-a").plugins[0]?.effectiveEnabled).toBe(true);
    expect(await service.listOpeners("project-a")).toEqual([
      { id: "test.opener.editor", label: "Editor" },
    ]);
  });

  it("shares enabled openers across projects", async () => {
    const { service } = await setup();
    await service.setEnabled("test.opener", true);
    expect(await service.listOpeners("project-b")).toEqual([
      { id: "test.opener.editor", label: "Editor" },
    ]);
  });

  it("lists openers when the plugin is enabled globally", async () => {
    const { service } = await setup();
    await service.setEnabled("test.opener", true);
    expect(await service.listOpeners("project-a")).toEqual([
      { id: "test.opener.editor", label: "Editor" },
    ]);
  });
});
