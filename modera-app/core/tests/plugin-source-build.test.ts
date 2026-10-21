import { writePluginPackage } from "./fixtures/plugin-package";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { buildSourcePlugin } from "../tools/plugin-build/source-build.mjs";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture(build: string) {
  const root = await mkdtemp(join(tmpdir(), "modera-plugin-source-build-"));
  roots.push(root);
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "src/index.ts"),
    "export function activate() { return {}; }",
  );
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ scripts: { build } }),
  );
  await writePluginPackage(root, {
    apiVersion: 1,
    id: "example.build",
    name: "Build",
    version: "1.0.0",
    main: "dist/index.cjs",
    permissions: [],
  });
  return root;
}
it("builds ordinary plugin sources with the distributed compiler", async () => {
  const root = await fixture("modera-plugin-build .");
  vi.stubEnv("npm_execpath", "");
  await buildSourcePlugin(root);
  expect(await readFile(join(root, "dist/index.cjs"), "utf8")).toContain(
    "activate",
  );
});
it("dispatches a plugin-owned build through npm with its directory and frontend steps intact", async () => {
  const root = await fixture(
    "npm --prefix upstream run build && modera-plugin-build .",
  );
  const npm = join(root, "fixture-npm.mjs");
  await writeFile(
    npm,
    `import { writeFile } from "node:fs/promises"; await writeFile("build-request.json", JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));`,
  );
  vi.stubEnv("npm_execpath", npm);
  await buildSourcePlugin(root);
  const request = JSON.parse(
    await readFile(join(root, "build-request.json"), "utf8"),
  );
  expect(request.args).toEqual(["run", "build"]);
  expect(request.cwd.toLowerCase()).toBe(root.toLowerCase());
});
it("reports a failed custom build instead of accepting a backend-only result", async () => {
  const root = await fixture("node tools/build.mjs");
  const npm = join(root, "fixture-npm.mjs");
  await writeFile(npm, "process.exit(1);");
  vi.stubEnv("npm_execpath", npm);
  await expect(buildSourcePlugin(root)).rejects.toThrow("Plugin build failed");
});
