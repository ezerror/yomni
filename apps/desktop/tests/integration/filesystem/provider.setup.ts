import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { PluginContext, PluginModule, ToolContext } from "@anypal/contracts";
import { CommandRegistry } from "../../../../../packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../../../../../packages/plugin-host/src/permission-registry";
import { FileCommandService } from "../../../src/main/plugins/files/file-command-service";
import { FileTransactions } from "../../../src/main/plugins/files/file-transactions";
import { readFileChunk } from "../../../src/main/plugins/files/file-preview-service";
import * as fs from "@anypal/plugin-sdk/workspace-fs";

// Test assembly only. No plugin source import and no runtime/product registration.
const services: FileCommandService[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const s of services.splice(0)) s.dispose();
  for (const path of directories.splice(0))
    await rm(path, { recursive: true, force: true });
});
async function activateForTest(
  activate: PluginModule["activate"],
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
    command: commandClient,
  } as PluginContext);
  registry.register(owner, contributions!.commands ?? [], options.signal);
  return contributions;
}

const transactions = new FileTransactions();
const signal = new AbortController().signal;
const client = {
  async execute(id: string, raw: unknown): Promise<any> {
    const input = raw as any;
    if (input.operation === "snapshot")
      return transactions.snapshot(input.path, signal, input.maxBytes);
    if (input.operation === "commit")
      return transactions.commit(input, signal, async (path) => path);
    if (input.operation === "readChunk")
      return readFileChunk(
        input.path,
        input.offset,
        input.length,
        signal,
        input.expectedVersion,
        input.expectedIdentity,
      );
    if (input.operation === "realpath") return fs.realpath(input.path);
    if (input.operation === "stat") {
      const s = await fs.stat(input.path);
      return {
        size: s.size,
        mtimeMs: s.mtimeMs,
        ctimeMs: s.ctimeMs,
        dev: s.dev,
        ino: s.ino,
        nlink: s.nlink,
        mode: s.mode,
        file: s.isFile?.() ?? false,
        directory: s.isDirectory?.() ?? false,
        symlink: s.isSymbolicLink?.() ?? false,
      };
    }
    if (input.operation === "list")
      return (await fs.readdir(input.path, { withFileTypes: true })).map(
        (e) => ({
          name: e.name,
          file: e.isFile(),
          directory: e.isDirectory(),
          symlink: e.isSymbolicLink(),
        }),
      );
    if (id === "pal.fs.read")
      return {
        content: (await fs.readFile(input.path)).toString(
          input.encoding ?? "utf8",
        ),
      };
    throw new Error("Unsupported test command");
  },
};

Object.defineProperty(
  globalThis,
  Symbol.for("pal.test.file-command-provider"),
  {
    configurable: true,
    value: { commands: client, activate: activateForTest },
  },
);
