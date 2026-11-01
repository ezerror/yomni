import { ResourceLifetime } from "@anypal/plugin-host";
import { afterAll, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolRegistry } from "@anypal/agent-host";
import { ToolExecutor } from "../../../packages/agent-host/src/tool-executor";
import { builtPlugin } from "./built-plugin";
import type { AgentPluginContext } from "@anypal/contracts/agent";
const storagePath = await mkdtemp(join(tmpdir(), "pal-terminal-test-"));
afterAll(() => rm(storagePath, { recursive: true, force: true }));

it("runs a command through the terminal plugin built and loaded as a package", async () => {
  // Same shape as plugin-standalone: the plugin is bundled by the plugin build
  // tool and loaded through the host's local loader, so nothing here reads the
  // plugin's source tree.
  const terminal = await builtPlugin("terminal");
  const manifest = terminal.source.manifest;
  const host: AgentPluginContext = {
    lifetime: new ResourceLifetime(),
    runBackground: (_context, task) => {
      void task(new AbortController().signal);
    },
    pluginId: manifest.id,
    storagePath,
    grantedPermissions: new Set(manifest.permissions),
    signal: new AbortController().signal,
  };
  const contributions = await terminal.module.activate(host);
  const registry = new ToolRegistry();
  registry.register(manifest.id, contributions!.tools![0]!);
  const executor = new ToolExecutor(
    registry,
    async () => true,
    new Set(["pal.process.spawn"]),
  );
  const result = JSON.parse(
    await executor.execute(
      {
        id: "c",
        name: "terminal_execute",
        input: { command: "echo standalone", description: "test" },
      },
      {
        workspacePath: terminal.resourcePath,
        projectId: "project",
        sessionId: "s",
        runId: "r",
        signal: new AbortController().signal,
      },
    ),
  );
  expect(result, JSON.stringify(result)).toMatchObject({ exitCode: 0 });
  expect(result.output).toContain("standalone");
});
