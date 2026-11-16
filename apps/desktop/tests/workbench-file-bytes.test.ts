import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import {
  PluginRuntime,
  backendCommandClient,
  parsePluginManifest,
  parsePluginPackage,
} from "@yomni/plugin-host";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  FilesystemClient,
  FILESYSTEM_BYTES_CONTRACT,
} from "@yomni/plugin-sdk/filesystem";
import { FileCommandService } from "../src/main/plugins/files/file-command-service";

it("reads projectless Markdown image bytes from the actual filesystem package using its bound workspace", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "yomni-workbench-bytes-")),
  );
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await writeFile(join(root, "preview.png"), bytes);
  const runtime: PluginRuntime = new PluginRuntime(
    [
      {
        context: (entry) => ({
          command: backendCommandClient({
            owner: entry.source.manifest.id,
            activation: entry.controller!.signal,
            registry: runtime.commands,
            serviceContext: () =>
              runtime.currentServiceCall(entry.source.manifest.id),
            callPolicy: () => runtime.currentCallPolicy(),
          }),
        }),
      },
    ],
    () => true,
    async (owner) => join(root, owner),
  );
  const files = new FileCommandService(join(root, "grants.json"), () => "test");
  await files.initialize();
  files.register(runtime);
  let consumer!: PluginContext;
  try {
    const directory = fileURLToPath(
      new URL("../../../plugins/filesystem/", import.meta.url),
    );
    const pkg = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    );
    const declaration = JSON.parse(
      await readFile(join(directory, "yomni-manifest.json"), "utf8"),
    );
    const manifest = parsePluginPackage(pkg, declaration).manifest;
    const require = createRequire(import.meta.url);
    const entry = join(directory, manifest.main!);
    runtime.add({
      manifest,
      resourcePath: directory,
      load: async () => {
        delete require.cache[require.resolve(entry)];
        return require(entry);
      },
    });
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.workbench",
        name: "Workbench",
        version: "1.0.0",
        apiVersion: 1,
        main: "test",
        declarations: {},
        permissions: ["yomni.fs.read"],
        consumes: { files: { ...FILESYSTEM_BYTES_CONTRACT, autoBind: true } },
      }),
      load: async () => ({
        activate: async (host) => {
          consumer = host;
        },
      }),
    });
    await runtime.reconcile(new Set(["yomni.filesystem", "example.workbench"]));
    const client = new FilesystemClient(consumer.services!.files!, {
      sessionId: "chat",
    });
    expect(
      (await client.readBytes({ workspacePath: root, path: "preview.png" }))
        .bytes,
    ).toEqual(Uint8Array.from(bytes));
  } finally {
    await runtime.close();
    files.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
