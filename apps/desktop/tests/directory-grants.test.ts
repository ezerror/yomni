import { FileCommandService } from "../src/main/plugins/files/file-command-service";
import { it, expect } from "vitest";
import { mkdtemp, mkdir, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  DIRECTORY_GRANTS_CONTRACT,
  DirectoryGrantsClient,
} from "@yomni/plugin-sdk/directory-grants";
import {
  DirectoryGrantRegistry,
  directoryGrantsSource,
} from "../src/main/platform/directory-grants-source";

it("keeps independent directory leases after RPC completion and releases them with their real provider generation", async () => {
  const root = await mkdtemp(join(tmpdir(), "directory-grants-")),
    owner = "test.sources",
    path = join(root, owner, "sources");
  await mkdir(path, { recursive: true });
  const registry = new DirectoryGrantRegistry(async (id) => join(root, id)),
    enabled = new Set(["yomni.native-directory-grants", owner]);
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  const files = new FileCommandService(
    join(root, "grants.json"),
    () => "test",
    undefined,
    async (scope) =>
      registry.roots({
        ...(scope.projectId ? { projectId: scope.projectId } : {}),
        ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
      }),
  );
  await files.initialize();
  files.register(runtime);
  let host!: PluginContext;
  runtime.add(directoryGrantsSource(registry));
  runtime.add({
    manifest: parsePluginManifest({
      id: owner,
      name: owner,
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.storage.write", "yomni.fs.write"],
      declarations: {
        consumes: {
          commands: [
            {
              id: "yomni.fs.write",
              reason: "Write generated source files into the leased directory",
            },
          ],
        },
      },
      consumes: { grants: { ...DIRECTORY_GRANTS_CONTRACT, autoBind: true } },
    }),
    load: async () => ({
      activate: async (context) => {
        host = context;
        return {};
      },
    }),
  });
  try {
    await runtime.reconcile(enabled);
    const client = new DirectoryGrantsClient(host.services!.grants!);
    const first = await client.grant({ path, scope: { sessionId: "one" } }),
      second = await client.grant({ path, scope: { sessionId: "one" } });
    expect(first.signal.aborted).toBe(false);
    first.release();
    expect(second.signal.aborted).toBe(false);
    expect(registry.roots({ sessionId: "one" })).toEqual([path]);
    const source = join(path, "scene.html");
    await runtime.commands.executeBound(
      owner,
      "yomni.fs.write",
      {
        operation: "commit",
        path: source,
        changes: [
          {
            path: source,
            expectedVersion: null,
            content: Buffer.from("<p>Source</p>").toString("base64"),
          },
        ],
      },
      { sessionId: "one", runId: "", signal: host.signal },
      { id: owner, locale: "en", sessionId: "one" },
      ["yomni.fs.write"],
    );
    expect(await readFile(source, "utf8")).toBe("<p>Source</p>");
    enabled.delete(owner);
    await runtime.reconcile(enabled);
    expect(second.signal.aborted).toBe(true);
    expect(registry.roots({ sessionId: "one" })).toEqual([]);
  } finally {
    await runtime.close();
    files.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
