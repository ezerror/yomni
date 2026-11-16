import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import {
  PluginRuntime,
  parsePluginManifest,
  type PluginSource,
} from "@yomni/plugin-host";
import { __bindPluginModule } from "@yomni/plugin-sdk";
import { createToolProvider } from "@yomni/plugin-sdk/tool-provider";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { AGENT_TOOLS_EXECUTION_CONTRACT } from "@yomni/contracts/agent-tools";
import { readPluginManifest } from "../../../packages/plugin-host/src/testing";
import { DesktopToolsClient } from "../../../tools/test-fixtures/desktop-tools-client";
import {
  desktopToolsSource,
  DESKTOP_TOOLS_OWNER,
} from "../src/main/plugins/embedded/desktop-tools";

const require = createRequire(import.meta.url);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-desktop-tools-"));
  const enabled = new Set([
    "yomni.agent-tools",
    "test.reader",
    "test.runner",
    DESKTOP_TOOLS_OWNER,
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  const directory = resolve("../../plugins/agent-tools");
  runtime.add({
    manifest: readPluginManifest(directory),
    resourcePath: directory,
    load: async () => {
      const entry = require.resolve(join(directory, "dist/index.cjs"));
      delete require.cache[entry];
      return require(entry);
    },
  });
  let finish: (() => void) | undefined;
  const entered = vi.fn();
  const definition = {
    id: "read",
    title: "Read",
    description: "Read a note",
    requiredPermissions: ["yomni.fs.read"],
    inputSchema: { type: "object" },
  };
  runtime.add({
    manifest: parsePluginManifest({
      id: "test.reader",
      name: "Reader",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.fs.read"],
      tools: [definition],
      declarations: {},
      contributions: ["services"],
      provides: {
        "test.reader.tools": {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
        },
      },
      consumes: {
        toolAuthorizations: {
          contract: "yomni.tools.authorizations",
          apiVersion: 1,
          transport: "reference",
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    }),
    load: async () =>
      __bindPluginModule({
        activate: async (host) => ({
          services: {
            "test.reader.tools": createToolProvider(host, [
              {
                definition,
                execute: async () => {
                  entered();
                  await new Promise<void>((resolve) => {
                    finish = resolve;
                  });
                  return { text: "note" };
                },
              },
            ]),
          },
        }),
      }),
  });
  runtime.add(desktopToolsSource);
  runtime.add({
    manifest: parsePluginManifest({
      id: "test.runner",
      name: "Runner",
      version: "1",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: ["yomni.agent-tools.execute"],
      consumes: {
        execution: { ...AGENT_TOOLS_EXECUTION_CONTRACT, autoBind: true },
      },
    }),
    load: async () => ({ activate: async () => ({}) }),
  });
  await runtime.reconcile(enabled);
  expect(runtime.list().filter((row) => row.state === "error")).toEqual([]);
  const client = new AgentToolsClient({
    catalog: runtime.serviceHandle(DESKTOP_TOOLS_OWNER, "catalog"),
    management: runtime.serviceHandle(DESKTOP_TOOLS_OWNER, "management"),
    approvals: runtime.serviceHandle(DESKTOP_TOOLS_OWNER, "approvals"),
  });
  const projection = new DesktopToolsClient(client);
  await projection.connect();
  const runner = new AgentToolsClient({
    execution: runtime.serviceHandle("test.runner", "execution"),
  });
  const controller = new AbortController();
  const context = {
    projectId: "project",
    sessionId: "session",
    runId: "run",
    signal: controller.signal,
  };
  cleanups.push(async () => {
    finish?.();
    controller.abort();
    projection.close();
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    runtime,
    enabled,
    projection,
    runner,
    client,
    entered,
    finish: () => finish?.(),
    context,
  };
}

it("projects real pending approvals and active tool cards, then resolves through the public owner", async () => {
  const f = await fixture();
  const pending = vi.fn(),
    settled = vi.fn();
  f.projection.onPending = pending;
  f.projection.onSettled = settled;
  const executor = await f.runner.openExecutor(f.context);
  const call = { id: "call", name: "read", input: {} };
  const execution = executor.execute(call, f.context);
  await vi.waitFor(() => expect(f.projection.list()).toHaveLength(1));
  expect(f.entered).not.toHaveBeenCalled();
  expect(pending).toHaveBeenCalledOnce();
  await f.projection.resolve(f.projection.list()[0]!.id, true);
  await vi.waitFor(() => expect(f.entered).toHaveBeenCalledOnce());
  expect(
    await f.client.presentation("session", "call", f.context),
  ).toMatchObject({ active: call });
  f.finish();
  expect(JSON.parse(await execution)).toMatchObject({ text: "note" });
  await vi.waitFor(() => expect(f.projection.list()).toEqual([]));
  expect(settled).toHaveBeenCalledOnce();
  expect(
    await f.client.presentation("session", "call", f.context),
  ).toMatchObject({ completed: { call } });
  await executor.close();
});

it("applies workbench tool preferences to the same real run catalog and restores inherited values", async () => {
  const f = await fixture();
  const scope = { projectId: "project", sessionId: "session" };
  expect(
    (await f.projection.settings(scope)).tools.find(
      (row) => row.definition.id === "read",
    )?.enabled,
  ).toBe(true);
  await f.projection.setLoadingMode(["read"], "off", scope);
  const disabled = await f.runner.openExecutor(f.context);
  expect(disabled.catalog()).not.toContainEqual(
    expect.objectContaining({ id: "read" }),
  );
  await disabled.close();
  await f.projection.setLoadingMode(["read"], null, scope);
  const restored = await f.runner.openExecutor(f.context);
  expect(restored.catalog()).toContainEqual(
    expect.objectContaining({ id: "read" }),
  );
  await restored.close();
  await f.projection.setEnabled(["test.reader"], false, true, {
    projectId: "project",
  });
  const ownerDisabled = await f.runner.openExecutor(f.context);
  expect(ownerDisabled.catalog()).not.toContainEqual(
    expect.objectContaining({ id: "read" }),
  );
  await ownerDisabled.close();
  await f.projection.setEnabled(["test.reader"], null, true, {
    projectId: "project",
  });
  expect(
    (await f.projection.settings(scope)).tools.find(
      (row) => row.definition.id === "read",
    )?.enabled,
  ).toBe(true);
});
