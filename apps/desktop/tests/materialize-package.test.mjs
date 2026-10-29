import { it, expect } from "vitest";
import {
  mkdir,
  mkdtemp,
  writeFile,
  rename,
  rm,
  lstat,
  readdir,
  readFile,
  symlink,
} from "node:fs/promises";
import { join, relative, resolve, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { materializePackage } from "../tools/distribution/materialize-package.mjs";

it("runs after relocation with conflicting versions and dependency cycles, without source links", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-materialize-"));
  const installation = join(root, "installation");
  const source = join(installation, "node_modules/app");
  const pkg = async (path, name, dependencies, code) => {
    await mkdir(path, { recursive: true });
    await writeFile(
      join(path, "package.json"),
      JSON.stringify({
        name,
        version: "1.0.0",
        main: "index.cjs",
        dependencies,
      }),
    );
    await writeFile(join(path, "index.cjs"), code);
  };
  try {
    await pkg(
      source,
      "app",
      { left: "1", right: "1" },
      'module.exports = [require("left"), require("right")];',
    );
    const modules = join(installation, "node_modules");
    await pkg(
      join(modules, "left"),
      "left",
      { shared: "1", cycle: "1" },
      'exports.name="left";exports.value=require("shared");exports.cycle=require("cycle");',
    );
    await pkg(
      join(modules, "right"),
      "right",
      { shared: "2" },
      'module.exports=require("shared");',
    );
    await pkg(join(modules, "shared"), "shared", {}, 'module.exports="one";');
    await pkg(
      join(modules, "right/node_modules/shared"),
      "shared",
      {},
      'module.exports="two";',
    );
    await pkg(
      join(modules, "cycle"),
      "cycle",
      { left: "1" },
      'module.exports=require("left").name;',
    );
    await materializePackage(source, join(root, "prepared"), installation);
    await rename(installation, join(root, "unavailable-source"));
    await rename(join(root, "prepared"), join(root, "relocated"));
    const inspect = async (path) => {
      expect((await lstat(path)).isSymbolicLink()).toBe(false);
      if ((await lstat(path)).isDirectory())
        for (const child of await readdir(path))
          await inspect(join(path, child));
    };
    await inspect(join(root, "relocated"));
    expect(createRequire(import.meta.url)(join(root, "relocated"))).toEqual([
      { name: "left", value: "one", cycle: "left" },
      "two",
    ]);
  } finally {
    const checked = relative(resolve(tmpdir()), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  }
});

it("ignores optional dependencies and peers found only in an ancestor host installation", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-materialize-optional-"));
  const installation = join(root, "installation"),
    source = join(installation, "node_modules/app");
  const writePackage = async (directory, data) => {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "package.json"), JSON.stringify(data));
  };
  try {
    await writePackage(source, {
      name: "app",
      version: "1.0.0",
      optionalDependencies: { "host-optional": "1" },
      peerDependencies: { "@types/host-peer": "1" },
      peerDependenciesMeta: { "@types/host-peer": { optional: true } },
    });
    await writePackage(join(root, "node_modules/host-optional"), {
      name: "host-optional",
      version: "1.0.0",
    });
    await writePackage(join(root, "node_modules/@types/host-peer"), {
      name: "@types/host-peer",
      version: "1.0.0",
    });
    const target = join(root, "prepared");
    await materializePackage(source, target, installation);
    expect(
      JSON.parse(await readFile(join(target, "package.json"), "utf8")).name,
    ).toBe("app");
    await expect(
      lstat(join(target, "node_modules/host-optional")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      lstat(join(target, "node_modules/@types/host-peer")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    const checked = relative(resolve(tmpdir()), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  }
});

it("reports a required dependency missing when only a host copy exists", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-materialize-required-"));
  const installation = join(root, "installation"),
    source = join(installation, "node_modules/app");
  try {
    await mkdir(source, { recursive: true });
    await writeFile(
      join(source, "package.json"),
      JSON.stringify({ name: "app", dependencies: { "host-required": "1" } }),
    );
    const host = join(root, "node_modules/host-required");
    await mkdir(host, { recursive: true });
    await writeFile(
      join(host, "package.json"),
      JSON.stringify({ name: "host-required", version: "1.0.0" }),
    );
    await expect(
      materializePackage(source, join(root, "prepared"), installation),
    ).rejects.toThrow("Prepared plugin dependency missing: host-required");
  } finally {
    const checked = relative(resolve(tmpdir()), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects optional dependency symlinks that escape from an otherwise contained candidate", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-materialize-link-"));
  const installation = join(root, "installation"),
    source = join(installation, "node_modules/app");
  try {
    await mkdir(source, { recursive: true });
    await writeFile(
      join(source, "package.json"),
      JSON.stringify({
        name: "app",
        optionalDependencies: { "escaping-peer": "1" },
      }),
    );
    const outside = join(root, "host-dependency");
    await mkdir(outside, { recursive: true });
    await writeFile(
      join(outside, "package.json"),
      JSON.stringify({ name: "escaping-peer", version: "1.0.0" }),
    );
    await symlink(
      outside,
      join(installation, "node_modules/escaping-peer"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(
      materializePackage(source, join(root, "prepared"), installation),
    ).rejects.toThrow("Plugin dependency escapes its prepared installation");
  } finally {
    const checked = relative(resolve(tmpdir()), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  }
});
