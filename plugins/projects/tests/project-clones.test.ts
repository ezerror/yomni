import { afterEach, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  access,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloneProjectDirectory } from "../src/project-clones";

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-project-clone-"));
  roots.push(root);
  const repository = join(root, "source");
  await mkdir(repository);
  await exec("git", ["init", repository], { windowsHide: true });
  await writeFile(join(repository, "README.md"), "clone fixture\n");
  await exec("git", ["-C", repository, "add", "."], { windowsHide: true });
  await exec(
    "git",
    [
      "-C",
      repository,
      "-c",
      "user.name=Yomni fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-m",
      "fixture",
    ],
    { windowsHide: true },
  );
  return { root, repository, parent: root, name: "destination" };
}
it("clones real committed files through the SDK workspace process into an exclusive folder", async () => {
  const input = await fixture();
  const progress: number[] = [];
  const path = await cloneProjectDirectory(
    input,
    new AbortController().signal,
    (value) => progress.push(value.completed),
  );
  expect(
    (await readFile(join(path, "README.md"), "utf8")).replace(/\r\n/g, "\n"),
  ).toBe("clone fixture\n");
  expect((await exec("git", ["-C", path, "rev-parse", "HEAD"])).stdout).toBe(
    (await exec("git", ["-C", input.repository, "rev-parse", "HEAD"])).stdout,
  );
  expect(progress[0]).toBe(0);
});

it("preserves an existing target and never starts Git against it", async () => {
  const input = await fixture();
  await mkdir(join(input.parent, input.name));
  await writeFile(join(input.parent, input.name, "keep.txt"), "preserve");
  const commands = async () => {
    throw new Error("must not execute");
  };
  await expect(
    cloneProjectDirectory(
      input,
      new AbortController().signal,
      () => {},
      commands,
    ),
  ).rejects.toMatchObject({ code: "targetExists" });
  expect(
    await readFile(join(input.parent, input.name, "keep.txt"), "utf8"),
  ).toBe("preserve");
});

it("reports unavailable Git and removes only the empty directory it just created", async () => {
  const input = await fixture();
  const commands = async () => {
    throw Object.assign(new Error("git unavailable"), {
      code: "gitUnavailable",
    });
  };
  await expect(
    cloneProjectDirectory(
      input,
      new AbortController().signal,
      () => {},
      commands,
    ),
  ).rejects.toMatchObject({ code: "gitUnavailable" });
  await expect(access(join(input.parent, input.name))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("does not create a directory when the operation has already been cancelled", async () => {
  const input = await fixture();
  const controller = new AbortController();
  controller.abort();
  await expect(
    cloneProjectDirectory(input, controller.signal, () => {}),
  ).rejects.toThrow();
  await expect(access(join(input.parent, input.name))).rejects.toMatchObject({
    code: "ENOENT",
  });
});
