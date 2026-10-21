import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../src";
import type { PluginContext, ToolContext } from "@pal/contracts";
import { CommandRegistry } from "@modera-host/plugin-host/src/command-registry";
import { PermissionRegistry } from "@modera-host/plugin-host/src/permission-registry";
import { FileCommandService } from "@modera-host/../apps/desktop/src/main/plugins/files/file-command-service";
import { afterEach } from "vitest";
const services: FileCommandService[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const s of services.splice(0)) s.dispose();
  for (const path of directories.splice(0))
    await rm(path, { recursive: true, force: true });
});
export async function activateForTest(
  options: Partial<PluginContext> & {
    storagePath: string;
    signal: AbortSignal;
    readDirectories?: string[];
  },
) {
  const owner = "pal.filesystem";
  const registry = new CommandRegistry(
    () => true,
    () => ["pal.fs.read", "pal.fs.write"],
  );
  const storage = await mkdtemp(join(tmpdir(), "filesystem-command-fixture-"));
  directories.push(storage);
  const service = new FileCommandService(
    join(storage, "grants.json"),
    () => "test",
  );
  services.push(service);
  await service.initialize();
  for (const path of options.readDirectories ?? [])
    await service.add(owner, "", path, false);
  service.register({
    commands: registry,
    permissions: new PermissionRegistry(),
    scopeSignal: () => options.signal,
  } as any);
  const commandClient = (context: ToolContext) => ({
    execute: (id: string, input: unknown) =>
      registry.executeBound(
        owner,
        id,
        input,
        context,
        { id: owner, locale: "en", sessionId: context.sessionId },
        [id],
      ),
  });
  const contributions = await activate({
    pluginId: owner,
    ...options,
    grantedPermissions: new Set(["pal.fs.read", "pal.fs.write"]),
    commands: commandClient,
  } as PluginContext);
  registry.register(owner, contributions!.commands ?? [], options.signal);
  return contributions;
}
