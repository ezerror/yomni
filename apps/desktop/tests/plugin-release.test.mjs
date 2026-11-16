import { pluginSourcePath } from "../tools/workspace-paths.mjs";
import { it, expect } from "vitest";
import { mkdtemp, readFile, readdir, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { x } from "tar";
const exec = promisify(execFile);
it("rejects the retired repository release command without publishing", async () => {
  await expect(
    exec(process.execPath, [
      resolve("../../packages/plugin-build/dist/package.mjs"),
      "release",
      pluginSourcePath("todo"),
      "--publish",
    ]),
  ).rejects.toMatchObject({ code: 1 });
});
it("packs an independent plugin as an npm archive with one Yomni declaration", async () => {
  const output = await mkdtemp(join(tmpdir(), "yomni-npm-delivery-"));
  try {
    await exec(process.execPath, [
      resolve("../../packages/plugin-build/dist/package.mjs"),
      "pack",
      pluginSourcePath("todo"),
      "--out",
      output,
    ]);
    const archives = (await readdir(output)).filter((name) =>
      name.endsWith(".tgz"),
    );
    expect(archives).toHaveLength(1);
    const extracted = join(output, "extracted");
    await mkdir(extracted);
    await x({ file: join(output, archives[0]), cwd: extracted });
    const pkg = JSON.parse(
      await readFile(join(extracted, "package/package.json"), "utf8"),
    );
    expect(pkg.yomni.id).toBe("yomni.todo");
    const declaration = JSON.parse(
      await readFile(join(extracted, "package", pkg.yomni.manifest), "utf8"),
    );
    expect(declaration.id).toBeUndefined();
    expect(declaration.title).toBeTruthy();
    expect(
      await readFile(join(extracted, "package", pkg.exports), "utf8"),
    ).toContain("activate");
    expect(await readdir(output)).not.toContain("plugin-release.json");
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}, 60_000);
