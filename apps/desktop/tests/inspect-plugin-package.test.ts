import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import {
  HOST_CAPABILITIES,
  hostCompatibilityIssues,
  samePluginApproval,
} from "@yomni/contracts";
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
  it("admits early UI only with a packaged renderer, valid static references and host support", async () => {
    const { root } = await fixture();
    const renderer = { module: "view", export: "Panel" };
    const declare = (content: Record<string, unknown>, early: boolean) => {
      const panel = {
        id: "example.plugin.panel",
        target: { slot: "test.window.main", version: 1 },
        content,
      };
      return writeFile(
        join(root, "dist/yomni-manifest.json"),
        JSON.stringify({
          title: "Example",
          ...(early ? { declarativeUi: true } : {}),
          hostRenderers: { view: { root: "dist", entry: "view.js" } },
          declarations: { consumes: { slots: [panel] } },
        }),
      );
    };

    await declare({ component: renderer }, true);
    await expect(inspectPluginPackage(root)).rejects.toThrow();
    await writeFile(
      join(root, "dist/view.js"),
      "export const Panel = () => null;",
    );
    const { manifest } = await inspectPluginPackage(root);
    expect(hostCompatibilityIssues(manifest)).toEqual([]);
    expect(
      hostCompatibilityIssues(manifest, {
        ...HOST_CAPABILITIES,
        "yomni.ui.declarativeMount": 0,
      }),
    ).toEqual(["Unsupported host capability: yomni.ui.declarativeMount@1"]);
    await declare({ component: renderer }, false);
    expect(
      samePluginApproval(manifest, (await inspectPluginPackage(root)).manifest),
    ).toBe(false);

    for (const content of [
      { component: { module: "missing", export: "Panel" } },
      { component: { module: "view" } },
      { component: renderer, renderer: "example.plugin.panel" },
      { frontend: "view" },
    ]) {
      await declare(content, true);
      await expect(inspectPluginPackage(root)).rejects.toThrow(
        "declared host-renderer component",
      );
    }
  });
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
