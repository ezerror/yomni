import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import {
  PluginRuntime,
  parsePluginManifest,
  backendCommandClient,
} from "@yomni/plugin-host";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  FilesystemClient,
  FILESYSTEM_BYTES_CONTRACT,
} from "@yomni/plugin-sdk/filesystem";
import { createFilesystemByteService } from "../src/byte-service";

it("reads workspace bytes through a normal scoped service and the existing file primitives", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yomni-file-bytes-")));
  const expected = Buffer.from("workspace image bytes");
  await writeFile(join(root, "image.png"), expected);
  const operations: string[] = [];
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
  const primitive = new AbortController();
  runtime.commands.register(
    "yomni.fs",
    [
      {
        id: "yomni.fs.read",
        title: "Read files",
        visibility: "public",
        readOnly: true,
        requiredPermissions: ["yomni.fs.read"],
        inputSchema: { type: "object" },
        run: async (raw, execution) => {
          expect(execution.context.projectId).toBeUndefined();
          expect(execution.context.sessionId).toBe("session");
          expect(execution.context.workspacePath).toBe(root);
          const input = raw as {
            operation: string;
            path: string;
            offset: number;
            length: number;
          };
          operations.push(input.operation);
          if (input.operation === "realpath") return realpath(input.path);
          if (input.operation === "stat") {
            const value = await stat(input.path);
            return {
              dev: value.dev,
              ino: value.ino,
              size: value.size,
              mtimeMs: value.mtimeMs,
              ctimeMs: value.ctimeMs,
              file: value.isFile(),
              directory: value.isDirectory(),
            };
          }
          if (input.operation === "readChunk")
            return {
              content: (await readFile(input.path))
                .subarray(input.offset, input.offset + input.length)
                .toString("base64"),
            };
          throw new Error("Unexpected file operation");
        },
      },
    ],
    primitive.signal,
    true,
  );
  let consumer!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "yomni.filesystem",
      name: "Filesystem",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      declarations: {
        consumes: {
          commands: [
            { id: "yomni.fs.read", reason: "Read workspace file bytes" },
          ],
        },
      },
      permissions: ["yomni.fs.read"],
      provides: { "yomni.filesystem.bytes": FILESYSTEM_BYTES_CONTRACT },
    }),
    load: async () => ({
      activate: async (host) => ({
        services: { "yomni.filesystem.bytes": createFilesystemByteService(host) },
      }),
    }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.reader",
      name: "Reader",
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
  try {
    await runtime.reconcile(new Set(["yomni.filesystem", "example.reader"]));
    const client = new FilesystemClient(consumer.services!.files!).withScope({
      sessionId: "session",
    });
    const value = await client.readBytes({
      workspacePath: root,
      path: "image.png",
    });
    expect(value.bytes).toEqual(Uint8Array.from(expected));
    expect(operations).toContain("readChunk");
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
