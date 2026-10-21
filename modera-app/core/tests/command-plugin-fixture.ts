import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type {
  PluginContext,
  PluginModule,
  ToolContext,
} from "@modera/contracts";
import { CommandRegistry } from "../packages/plugin-host/src/command-registry";
import { ProcessCommandService } from "../apps/desktop/src/main/processes/process-command-service";
import { PermissionRegistry } from "../packages/plugin-host/src/permission-registry";
import { FileCommandService } from "../apps/desktop/src/main/plugins/files/file-command-service";
const disposers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});
/** Installed plugin integration fixture: actual command registry and host file policy. */
export async function activateCommandPlugin(
  module: PluginModule,
  context: PluginContext,
) {
  const root = await mkdtemp(join(tmpdir(), "command-plugin-"));
  const owner = context.pluginId;
  const commands = new CommandRegistry(
    () => true,
    () => [...context.grantedPermissions],
  );
  const files = new FileCommandService(
    join(root, "grants.json"),
    () => "fixture",
  );
  await files.initialize();
  const runtime = {
    commands,
    permissions: new PermissionRegistry(),
    scopeSignal: () => context.signal,
  };
  files.register(runtime as never);
  const account = new AbortController();
  const processes = new ProcessCommandService(
    runtime as never,
    () => account.signal,
  );
  processes.register();
  disposers.push(async () => {
    account.abort();
    files.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const contributions = await module.activate({
    ...context,
    commands:
      context.commands ??
      ((bound: ToolContext) => ({
        execute: (id, input) =>
          commands.executeBound(
            owner,
            id,
            input,
            bound,
            { id: owner, locale: "en", sessionId: bound.sessionId },
            [id],
          ),
      })),
  });
  commands.register(owner, contributions?.commands ?? [], context.signal);
  return contributions;
}
