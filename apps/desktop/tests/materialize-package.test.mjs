import { it, expect } from "vitest";
import {
  mkdir,
  mkdtemp,
  writeFile,
  rename,
  rm,
  lstat,
  readdir,
} from "node:fs/promises";
import { join, relative, resolve, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { materializePackage } from "../tools/distribution/materialize-package.mjs";

it.each([true, false])(
  "keeps ancestor host packages outside the prepared graph (optional=%s)",
  async (optional) => {
    const root = await mkdtemp(join(tmpdir(), "pal-materialize-peer-"));
    const installation = join(root, "installation");
    const source = join(installation, "node_modules", "fixture");
    const hostPeer = join(root, "node_modules", "host-only-peer");
    const destination = join(root, "product");
    try {
      await mkdir(source, { recursive: true });
      await mkdir(hostPeer, { recursive: true });
      await writeFile(
        join(hostPeer, "package.json"),
        JSON.stringify({ name: "host-only-peer", version: "1.0.0" }),
      );
      await writeFile(
        join(source, "package.json"),
        JSON.stringify({
          name: "fixture",
          version: "1.0.0",
          peerDependencies: { "host-only-peer": "*" },
          ...(optional
            ? { peerDependenciesMeta: { "host-only-peer": { optional: true } } }
            : {}),
        }),
      );
      if (optional) {
        await materializePackage(source, destination, installation);
        await expect(
          lstat(join(destination, "node_modules", "host-only-peer")),
        ).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        await expect(
          materializePackage(source, destination, installation),
        ).rejects.toThrow("Prepared plugin dependency missing: host-only-peer");
      }
    } finally {
      const checked = relative(resolve(tmpdir()), root);
      if (!checked || checked.startsWith("..") || isAbsolute(checked))
        throw new Error("Unsafe test cleanup");
      await rm(root, { recursive: true, force: true });
    }
  },
);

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
