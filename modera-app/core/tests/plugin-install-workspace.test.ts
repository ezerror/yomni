import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { parse } from "yaml";
import {
  createPluginInstallWorkspace,
  planPluginInstallWorkspace,
} from "../apps/desktop/src/main/plugins/packages/install-workspace";

const pkg = {
  name: "@example/voice",
  version: "1.2.3",
  type: "module",
  exports: "./dist/index.js",
  dependencies: { "example-recognizer": "2.0.0" },
  scripts: { install: "run-plugin-script" },
  packageManager: "pnpm@1.0.0",
  pnpm: { ignoreScripts: false },
  devDependencies: { "private-dev-tool": "file:../tools" },
  pal: {
    id: "example.voice",
    apiVersion: 1,
    runtime: "node",
    manifest: "./dist/pal-manifest.json",
  },
};
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  }
});
describe("independent plugin dependency preparation root", () => {
  it("installs the exact plugin package instead of adopting its source workspace", () => {
    const plan = planPluginInstallWorkspace(pkg, "https://registry.npmjs.org");
    expect(JSON.parse(plan.packageJson)).toEqual({
      name: "pal-plugin-installation",
      version: "0.0.0",
      private: true,
      dependencies: { "@example/voice": "1.2.3" },
    });
    expect(plan.plugin.dependencies).toEqual(pkg.dependencies);
    expect(pkg.scripts.install).toBe("run-plugin-script");
    expect(parse(plan.workspaceYaml)).toMatchObject({
      ignoreScripts: true,
      ignorePnpmfile: true,
      managePackageManagerVersions: false,
      autoInstallPeers: false,
      strictPeerDependencies: true,
      packageImportMethod: "copy",
    });
    expect(plan.npmrc).toBe("registry=https://registry.npmjs.org/\n");
  });
  it.each([
    "http://registry.example",
    "https://user:secret@registry.example",
    "https://registry.example/?token=secret",
    "https://registry.example/#x",
    "https://registry.example/\nignore-scripts=false",
  ])(
    "rejects credentials or configuration injection in registry %s",
    (registry) =>
      expect(() => planPluginInstallWorkspace(pkg, registry)).toThrow(),
  );
  it("creates only a new host-owned root and refuses to overwrite an installation", async () => {
    const parent = await mkdtemp(join(tmpdir(), "pal-install-workspace-"));
    roots.push(parent);
    const target = join(parent, "staging");
    const plan = planPluginInstallWorkspace(pkg, "https://registry.npmjs.org/");
    await createPluginInstallWorkspace(target, plan);
    expect(await readFile(join(target, "package.json"), "utf8")).toBe(
      plan.packageJson,
    );
    await writeFile(join(target, "package.json"), "existing installation");
    await expect(createPluginInstallWorkspace(target, plan)).rejects.toThrow();
    expect(await readFile(join(target, "package.json"), "utf8")).toBe(
      "existing installation",
    );
  });
});
