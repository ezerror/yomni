import { pluginPath } from "../tools/workspace-paths.mjs";
import { it, expect } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
it("rejects the removed signing-key release workflow", async () => {
  await expect(
    exec(process.execPath, [
      resolve("core/packages/plugin-build/dist/package.mjs"),
      "release",
      pluginPath("todo"),
      "--repo",
      "example/plugin-todo",
      "--key",
      "unused.pem",
    ]),
  ).rejects.toMatchObject({
    stderr: expect.stringContaining("--key has been removed"),
  });
});
it("prepares a repository release without a signing key and defaults the tag to the plugin version", async () => {
  const output = await mkdtemp(join(tmpdir(), "modera-unsigned-release-"));
  try {
    await exec(process.execPath, [
      resolve("core/packages/plugin-build/dist/package.mjs"),
      "release",
      pluginPath("todo"),
      "--repo",
      "modera-ai/plugin-todo",
      "--out",
      output,
    ]);
    const metadata = JSON.parse(
      await readFile(join(output, "plugin-release.json"), "utf8"),
    );
    expect(metadata.repository).toBe("modera-ai/plugin-todo");
    const entry = metadata.entries[0];
    expect(metadata.tag).toBe(`v${entry.manifest.version}`);
    const bytes = await readFile(
      join(output, new URL(entry.url).pathname.split("/").pop()),
    );
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
    expect(bytes.length).toBe(entry.bytes);
    await expect(
      readFile(join(output, "market-source.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}, 30_000);
