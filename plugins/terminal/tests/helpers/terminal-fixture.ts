import type { AgentPluginCapabilities } from "@anypal/plugin-sdk/agent";

import { processHost } from "./process-host.mjs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { PluginContext } from "@anypal/plugin-sdk";
import type { ToolContext } from "@anypal/plugin-sdk/agent";
import { readPluginManifest } from "../../../../packages/plugin-host/src/testing";
import { ResourceLifetime } from "../../../../packages/plugin-host/src/resource-lifetime";
import { activate } from "../../src";
import { toolProviderFixture } from "../../../../tools/test-fixtures/tool-provider-client";

type DomainPluginContext = PluginContext & AgentPluginCapabilities;
const manifest = readPluginManifest(new URL("../..", import.meta.url));

/** Only supplies the SDK lifecycle contract; no dependency on host internals. */
export async function terminalFixture() {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "pal-terminal-test-")),
  );
  const lifetime = new AbortController();
  let scope = new AbortController();
  const tasks = new Set<Promise<void>>();
  const host: DomainPluginContext = {
    lifetime: new ResourceLifetime(lifetime.signal),
    ...processHost(() => AbortSignal.any([lifetime.signal, scope.signal])),
    pluginId: manifest.id,
    storagePath: root,
    grantedPermissions: new Set(manifest.permissions),
    signal: lifetime.signal,
    tasks: {
      start: (input) => {
        const controller = new AbortController();
        const signal = AbortSignal.any([
          lifetime.signal,
          scope.signal,
          controller.signal,
          ...(input.signal ? [input.signal] : []),
        ]);
        const task = Promise.resolve().then(() =>
          input.run({ signal, invocation: input.context!, update() {} }),
        );
        tasks.add(task as Promise<void>);
        void task
          .finally(() => tasks.delete(task as Promise<void>))
          .catch(() => {});
        return {
          id: "task",
          result: () => task,
          cancel: async () => {
            controller.abort();
            await task;
          },
        } as never;
      },
    },
  };
  const context: ToolContext = {
    projectId: "p",
    sessionId: "s",
    runId: "r",
    workspacePath: root,
    signal: new AbortController().signal,
  };
  const drain = () => Promise.all([...tasks]);
  return {
    root,
    host,
    activate: () => toolProviderFixture(activate, host, manifest),
    context,
    drain,
    revokeScope() {
      scope.abort();
      scope = new AbortController();
    },
    async close() {
      lifetime.abort();
      scope.abort();
      await Promise.allSettled([...tasks]);
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    },
  };
}

export function nodeCommand(script: string) {
  const argument = `eval(Buffer.from('${Buffer.from(script).toString("base64")}','base64').toString())`;
  const quote = (value: string) =>
    `'${value.replaceAll("'", process.platform === "win32" ? "''" : `'"'"'`)}'`;
  return `${process.platform === "win32" ? "& " : ""}${quote(process.execPath)} -e ${quote(argument)}`;
}
