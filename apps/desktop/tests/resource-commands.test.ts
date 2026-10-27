import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";
import { registerResourceCommands } from "../src/main/plugins/commands/resource-commands";
import { configureResourceArtifacts } from "../src/main/infrastructure/resource-artifacts";
import { ArtifactDirectories } from "../src/main/plugins/files/artifact-directories";
vi.mock("electron", () => ({
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
}));
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=";

it("confines image resources to their conversation and owner and rejects unauthorized attachments", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-resources-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "project");
  await mkdir(workspace);
  configureResourceArtifacts(
    join(root, "plugin-storage"),
    new ArtifactDirectories(
      join(root, "plugin-storage"),
      async (context) =>
        ({
          id: context.sessionId,
          projectId: context.projectId!,
          createdAt: "2026-10-27T00:00:00Z",
        }) as never,
    ),
  );
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => root,
  );
  cleanup.push(() => runtime.close());
  const ids = [
    "pal.host.resources.prepare",
    "pal.host.resources.save",
    "pal.host.resources.read",
  ];
  const dispose = registerResourceCommands(runtime, async () => {
    throw new Error("Attachment outside conversation");
  });
  cleanup.push(async () => dispose());
  for (const id of ["example.one", "example.two"])
    runtime.add({
      manifest: parsePluginManifest({
        apiVersion: 1,
        id,
        name: id,
        version: "1",
        main: "index.js",
        permissions: ["pal.fs.read", "pal.fs.write"],
        declarations: {
          consumes: {
            commands: ids.map((id) => ({ id, reason: "Test resources" })),
          },
        },
      }),
      load: async () => ({ activate: async () => ({}) }),
    });
  await runtime.reconcile(new Set(["example.one", "example.two"]));
  const call = (
    owner: string,
    id: string,
    input: unknown,
    sessionId = "s",
    signal = new AbortController().signal,
  ) =>
    runtime.commands.executeBound(
      owner,
      id,
      input,
      {
        projectId: "p",
        sessionId,
        workspacePath: workspace,
        runId: "r",
        signal,
      },
      { id: owner, sessionId, locale: "en" },
      [id],
    );
  await call("example.one", ids[0]!, {});
  const result = (await call("example.one", ids[1]!, {
    data: png,
    name: "picture.png",
    mimeType: "image/png",
  })) as {
    path: string;
  };
  expect(
    await call("example.one", ids[2]!, { path: result.path }),
  ).toMatchObject({ data: png });
  await expect(
    call("example.two", ids[2]!, { path: result.path }),
  ).rejects.toThrow("another plugin");
  await expect(
    call("example.one", ids[2]!, { path: result.path }, "other"),
  ).rejects.toThrow(/outside conversation/i);
  await expect(
    call("example.one", ids[2]!, { path: "../outside.png" }),
  ).rejects.toThrow("PATH");
  await expect(
    call("example.one", ids[2]!, {
      path: "attachment:00000000-0000-0000-0000-000000000000",
    }),
  ).rejects.toThrow(/outside conversation/i);
  await writeFile(join(workspace, "fake.png"), "not an image");
  expect(
    await call("example.one", ids[2]!, { path: "fake.png" }),
  ).toMatchObject({ data: Buffer.from("not an image").toString("base64") });
  await expect(
    call(
      "example.one",
      ids[1]!,
      { data: png, name: "picture.png", mimeType: "image/png" },
      "s",
      AbortSignal.abort(),
    ),
  ).rejects.toThrow();
  await runtime.reconcile(new Set());
  await expect(
    call("example.one", ids[2]!, { path: result.path }),
  ).rejects.toThrow("unavailable");
});
