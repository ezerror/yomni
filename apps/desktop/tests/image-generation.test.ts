import { configureImageArtifacts } from "../src/main/infrastructure/image-artifacts";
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
import { join } from "node:path";
import { tmpdir } from "node:os";
import { imagePath } from "../src/main/infrastructure/image-artifacts";
import {
  imageReferencePath,
  saveImageArtifact,
  prepareImageOutput,
} from "../src/main/infrastructure/image-artifacts";
import type { ToolContext } from "@anypal/contracts";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=",
  "base64",
);
let workspace: string;
let profile: string;
let context: ToolContext;
beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), "pal-image-profile-"));
  configureImageArtifacts(profile);
  workspace = await mkdtemp(join(tmpdir(), "pal-images-"));
  context = {
    workspacePath: workspace,
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
  };
});
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
  await rm(profile, { recursive: true, force: true });
});
const save = () => saveImageArtifact(
  png, workspace, { model: "test-provider", owner: "example.images" },
  context.signal, context.sessionId,
);

it("stores unique image artifacts and metadata outside the workspace", async () => {
  const first = await save(), second = await save();
  expect(first.path).not.toBe(second.path);
  expect(first.path.startsWith(profile)).toBe(true);
  expect(await readdir(workspace)).toEqual([]);
  expect(await readFile(first.path)).toEqual(png);
  expect(JSON.parse(await readFile(first.path.replace("image.png", "metadata.json"), "utf8")))
    .toMatchObject({ model: "test-provider", owner: "example.images" });
});

it.each(["../ref.png", "C:\\ref.png", "ref.png:stream", ".git/config", "dir/../ref.png"])(
  "rejects unsafe reference %s", async (path) => {
    await expect(imagePath(workspace, path)).rejects.toThrow("INVALID");
  },
);

it("does not overwrite a conflicting artifact root", async () => {
  await writeFile(join(profile, "image-outputs"), "keep");
  await expect(prepareImageOutput(workspace, "session")).rejects.toThrow("UNSAFE");
  expect(await readFile(join(profile, "image-outputs"), "utf8")).toBe("keep");
});

it("rejects nonregular input paths and linked artifact directories", async () => {
  await mkdir(join(workspace, "folder"));
  await expect(imagePath(workspace, "folder")).rejects.toThrow("UNSAFE");
  await symlink(join(workspace, "folder"), join(profile, "image-outputs"), "junction");
  await expect(prepareImageOutput(workspace, "session")).rejects.toThrow("UNSAFE");
});

it("reuses managed output references without accepting unrelated absolute files", async () => {
  const first = await save();
  expect(await imageReferencePath(workspace, first.path)).toBe(first.path);
  const outside = join(workspace, "outside.png");
  await writeFile(outside, png);
  await expect(imageReferencePath(workspace, outside)).rejects.toThrow("IMAGE_PATH_INVALID");
});
