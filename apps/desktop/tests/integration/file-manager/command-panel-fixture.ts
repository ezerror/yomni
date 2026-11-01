import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { CommandRegistry } from "../../../../../packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../../../../../packages/plugin-host/src/permission-registry";
import { FileCommandService } from "../../../src/main/plugins/files/file-command-service";
import { builtPlugin } from "../../built-plugin";
import type { PluginUiRequest } from "@anypal/contracts";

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
    lifetime: () => ({ signal: lifetime.signal }),
    executionSignal: () => lifetime.signal,
  } as any);
  const { source } = await builtPlugin("file-manager");
  const module = await source.load();
  const contributions = (await module.activate({
    pluginId: source.manifest.id,
    signal: lifetime.signal,
    grantedPermissions: source.manifest.permissions,
  } as any))!;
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
        command: commands(boundContext, boundRequest),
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
