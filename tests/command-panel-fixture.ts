import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { CommandRegistry } from "../../../modera/modera-app/core/packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../../../modera/modera-app/core/packages/plugin-host/src/permission-registry";
import { FileCommandService } from "../../../modera/modera-app/core/apps/desktop/src/main/plugins/files/file-command-service";
import { activate } from "../src/index";
import type { PluginUiRequest } from "@pal/contracts";

const disposers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});

/** Actual dispatcher and file policy, including remote transport and scoped grants. */
export async function panel(workspacePath: string) {
  const storage = await mkdtemp(join(tmpdir(), "pal-panel-commands-"));
  const lifetime = new AbortController();
  const registry = new CommandRegistry(
    () => true,
    () => ["pal.fs.read", "pal.fs.write", "pal.process.spawn"],
  );
  const files = new FileCommandService(
    join(storage, "grants.json"),
    () => "test",
  );
  await files.initialize();
  files.register({
    commands: registry,
    permissions: new PermissionRegistry(),
    scopeSignal: () => lifetime.signal,
  } as any);
  const contributions = await activate({
    pluginId: "pal.file-manager",
    signal: lifetime.signal,
  } as any);
  const dispose = registry.register(
    "pal.file-manager",
    contributions.commands ?? [],
    lifetime.signal,
  );
  disposers.push(async () => {
    lifetime.abort();
    dispose();
    files.dispose();
    await rm(storage, { recursive: true, force: true });
  });
  const context = {
    workspacePath,
    projectId: "p",
    sessionId: "s",
    runId: "test",
    signal: lifetime.signal,
  };
  const request: PluginUiRequest = {
    id: "pal.file-manager.panel",
    sessionId: "s",
    locale: "zh-CN",
  };
  const commands = (bound: typeof context, source: PluginUiRequest) => ({
    execute: (id: string, input: unknown) =>
      registry.executeBound("pal.file-manager", id, input, bound, source, [id]),
  });
  return {
    context,
    request,
    render: (boundRequest = request, boundContext = context) =>
      contributions.ui![0]!.render(boundRequest, boundContext, {
        request: boundRequest,
        context: boundContext,
        commands: commands(boundContext, boundRequest),
      }),
    run: (
      name: string,
      input: unknown,
      boundRequest = request,
      boundContext = context,
    ) =>
      registry.executeBound(
        "pal.file-manager",
        "pal.file-manager." + name,
        input,
        boundContext,
        boundRequest,
        contributions.ui![0]!.commands!,
      ) as Promise<any>,
  };
}
