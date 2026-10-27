import { afterEach, beforeEach, expect, it } from "vitest";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
  mkdir,
  symlink,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import type { ToolContext } from "@anypal/contracts";
import { ArtifactDirectories } from "../src/main/plugins/files/artifact-directories";
import {
  configureResourceArtifacts,
  saveResourceArtifact,
  prepareResourceOutput,
  projectResourcePath,
  resourceReferencePath,
  readResource,
  discardResourceArtifact,
} from "../src/main/infrastructure/resource-artifacts";
let root: string;
let workspace: string;
let storage: string;
let context: ToolContext;
let manager: ArtifactDirectories;
const owner = "example.artifacts";
const input = {
  name: "result.txt",
  mimeType: "text/plain",
  data: Buffer.from("original").toString("base64"),
  metadata: { model: "test", owner: "forged", sessionId: "forged" },
};
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pal-resources-"));
  workspace = join(root, "project");
  storage = join(root, "plugin-storage");
  await mkdir(workspace);
  context = {
    workspacePath: workspace,
    projectId: "project",
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
  };
  manager = new ArtifactDirectories(
    storage,
    async (c) =>
      ({
        id: c.sessionId,
        projectId: c.projectId,
        createdAt: "2026-10-27T12:00:00Z",
      }) as never,
  );
  configureResourceArtifacts(storage, manager);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const save = (c = context) => saveResourceArtifact(owner, c, input);

it("stores simultaneous same-name versions outside the project under the dated conversation", async () => {
  const [first, second] = await Promise.all([save(), save()]);
  expect(first.path).not.toBe(second.path);
  expect(first.path).toContain(
    join(owner, "artifacts", "2026", "10", "27", "session", "resources"),
  );
  expect(await readFile(first.path, "utf8")).toBe("original");
  expect(await readdir(workspace)).toEqual([]);
  expect(
    JSON.parse(
      await readFile(join(dirname(first.path), "metadata.json"), "utf8"),
    ),
  ).toMatchObject({
    model: "test",
    owner,
    projectId: "project",
    sessionId: "session",
    name: input.name,
  });
  const changed = await saveResourceArtifact(owner, context, {
    ...input,
    data: Buffer.from("changed").toString("base64"),
  });
  expect(await readFile(first.path, "utf8")).toBe("original");
  expect(await readFile(changed.path, "utf8")).toBe("changed");
});

it("scopes reads to the bound conversation, project and plugin, including host display", async () => {
  const first = await save();
  expect((await readResource(first.path, context, owner)).toString()).toBe(
    "original",
  );
  expect(await resourceReferencePath(first.path, context)).toBe(first.path);
  await expect(
    readResource(first.path, { ...context, sessionId: "other" }, owner),
  ).rejects.toThrow("outside conversation");
  await expect(
    readResource(first.path, { ...context, projectId: "other" }, owner),
  ).rejects.toThrow("outside conversation");
  await expect(
    readResource(first.path, context, "example.other"),
  ).rejects.toThrow("another plugin");
  await expect(
    readResource(join(dirname(first.path), "metadata.json"), context, owner),
  ).rejects.toThrow("outside conversation");
});

it("reads project files by relative or absolute path and denies unrelated files", async () => {
  await writeFile(join(workspace, "reference.png"), "project data");
  for (const path of [
    "reference.png",
    "./reference.png",
    join(workspace, "reference.png"),
  ])
    expect((await readResource(path, context, owner)).toString()).toBe(
      "project data",
    );
  await writeFile(join(root, "outside.txt"), "outside");
  await expect(
    readResource(join(root, "outside.txt"), context, owner),
  ).rejects.toThrow("PATH");
});

it.each([
  "../ref.png",
  "C:\\ref.png",
  "ref.png:stream",
  ".git/config",
  "dir/../ref.png",
])("rejects unsafe relative file reference %s", async (path) => {
  await expect(projectResourcePath(workspace, path)).rejects.toThrow("INVALID");
});

it("uses local conversation resources while the selected SSH workspace is unavailable", async () => {
  const remote = { ...context, workspacePath: "ssh://offline/project" };
  const first = await save(remote);
  expect((await readResource(first.path, remote, owner)).toString()).toBe(
    "original",
  );
});

it("does not follow links in resource directories or project references", async () => {
  const directory = await prepareResourceOutput(owner, context);
  await rm(directory, { recursive: true });
  await symlink(workspace, directory, "junction");
  await expect(save()).rejects.toThrow("UNSAFE");
  await mkdir(join(workspace, "real"));
  await writeFile(join(workspace, "real", "file.txt"), "safe");
  await symlink(join(workspace, "real"), join(workspace, "link"), "junction");
  await expect(readResource("link/file.txt", context, owner)).rejects.toThrow(
    "UNSAFE",
  );
});

it("rejects an artifact directory inside the project and an unbound conversation", async () => {
  configureResourceArtifacts(
    workspace,
    new ArtifactDirectories(
      workspace,
      async () =>
        ({
          id: "session",
          projectId: "project",
          createdAt: "2026-10-27",
        }) as never,
    ),
  );
  await expect(save()).rejects.toThrow("outside the workspace");
  configureResourceArtifacts(
    storage,
    new ArtifactDirectories(storage, async () => null),
  );
  await expect(save()).rejects.toThrow("Bound conversation");
});

it("cleans up only a rejected immutable resource and revokes writable grants on cancellation", async () => {
  const controller = new AbortController();
  const bound = { ...context, signal: controller.signal };
  const first = await save(bound),
    second = await save(bound);
  controller.abort();
  await discardResourceArtifact(first.path, owner, bound);
  await expect(readFile(first.path)).rejects.toThrow();
  expect(await readFile(second.path, "utf8")).toBe("original");
  expect(await manager.writableRoots(context)).toEqual([]);
  await expect(save(bound)).rejects.toThrow();
});

it.each(["../escape.txt", "metadata.json", "NUL.txt"])(
  "rejects resource filename %s",
  async (name) => {
    await expect(
      saveResourceArtifact(owner, context, { ...input, name }),
    ).rejects.toThrow("NAME_INVALID");
  },
);

it("supports multilingual prompt metadata and rejects oversized metadata before creating a resource", async () => {
  const metadata = {
    prompt: "图".repeat(32000),
    revisedPrompt: "改".repeat(32000),
  };
  const result = await saveResourceArtifact(owner, context, {
    ...input,
    metadata,
  });
  expect((await readResource(result.path, context, owner)).toString()).toBe(
    "original",
  );
  await expect(
    saveResourceArtifact(owner, context, {
      ...input,
      metadata: { prompt: "图".repeat(200000) },
    }),
  ).rejects.toThrow("metadata too large");
});
