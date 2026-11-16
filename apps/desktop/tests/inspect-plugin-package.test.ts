import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { inspectPluginPackage } from "../src/main/plugins/packages/inspect-package";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-npm-inspection-"));
  roots.push(root);
  await mkdir(join(root, "dist"));
  const pkg = {
    name: "@example/plugin",
    version: "1.0.0",
    type: "module",
    exports: "./dist/index.js",
    yomni: {
      id: "example.plugin",
      apiVersion: 1,
      runtime: "node",
      manifest: "./dist/yomni-manifest.json",
    },
  };
  await writeFile(join(root, "package.json"), JSON.stringify(pkg));
  await writeFile(
    join(root, "dist/yomni-manifest.json"),
    JSON.stringify({ title: "Example", permissions: [] }),
  );
  // Inspection must not evaluate this code or require any installed npm dependency.
  await writeFile(
    join(root, "dist/index.js"),
    'throw new Error("PLUGIN CODE EXECUTED");',
  );
  return { root, pkg };
}
describe("staged npm package inspection", () => {
  it("reads formal package and declaration without evaluating entry", async () => {
    const { root } = await fixture();
    expect((await inspectPluginPackage(root)).manifest).toMatchObject({
      id: "example.plugin",
      version: "1.0.0",
    });
  });
  it("requires a real entry, without using old plugin.json as a fallback", async () => {
    const { root } = await fixture();
    await rm(join(root, "dist/index.js"));
    await writeFile(
      join(root, "plugin.json"),
      JSON.stringify({ main: "available.cjs" }),
    );
    await expect(inspectPluginPackage(root)).rejects.toThrow();
  });
  it("parses complete valid JSON metadata beyond the former size cap", async () => {
    const { root } = await fixture();
    await writeFile(
      join(root, "dist/yomni-manifest.json"),
      " ".repeat(2 * 1024 * 1024 + 1) +
        JSON.stringify({ title: "Example", permissions: [] }),
    );
    await expect(inspectPluginPackage(root)).resolves.toMatchObject({
      manifest: { id: "example.plugin" },
    });
  });
  it("rejects a declaration whose parent link escapes the package", async () => {
    const { root, pkg } = await fixture();
    const outside = await mkdtemp(
      join(tmpdir(), "yomni-npm-inspection-outside-"),
    );
    roots.push(outside);
    await writeFile(
      join(outside, "manifest.json"),
      JSON.stringify({ title: "Outside", permissions: [] }),
    );
    await symlink(outside, join(root, "linked"), "junction");
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        ...pkg,
        yomni: { ...pkg.yomni, manifest: "./linked/manifest.json" },
      }),
    );
    await expect(inspectPluginPackage(root)).rejects.toThrow("escapes");
  });
  it("checks frontend entry existence before registration", async () => {
    const { root } = await fixture();
    await writeFile(
      join(root, "dist/yomni-manifest.json"),
      JSON.stringify({
        title: "Example",
        frontends: { panel: { root: "dist/ui", entry: "index.html" } },
      }),
    );
    await expect(inspectPluginPackage(root)).rejects.toThrow();
  });
});
