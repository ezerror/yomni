import { it, expect } from "vitest";
import {
  mkdir,
  mkdtemp,
  writeFile,
  rename,
  rm,
  lstat,
  readdir,
  symlink,
} from "node:fs/promises";
import { join, relative, resolve, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { materializePackage } from "../tools/distribution/materialize-package.mjs";

async function fixturePackage(
  directory,
  name,
  metadata = {},
  code = 'module.exports="app";',
) {
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({ name, version: "1.0.0", main: "index.cjs", ...metadata }),
  );
  await writeFile(join(directory, "index.cjs"), code);
}

async function withInstallation(run) {
  const root = await mkdtemp(join(tmpdir(), "pal-materialize-optional-"));
  const installation = join(root, "installation");
  const source = join(installation, "node_modules/app");
  const destination = join(root, "materialized");
  try {
    await run({ root, installation, source, destination });
  } finally {
    const checked = relative(resolve(tmpdir()), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  }
}

const optionalManifest = (kind) =>
  kind === "dependency"
    ? { optionalDependencies: { "optional-package": "1" } }
    : {
        peerDependencies: { "optional-package": "1" },
        peerDependenciesMeta: { "optional-package": { optional: true } },
      };

it.each(["dependency", "peer"])(
  "does not borrow a missing optional %s from the host installation",
  async (kind) => {
    await withInstallation(
      async ({ root, installation, source, destination }) => {
        await fixturePackage(source, "app", optionalManifest(kind));
        const ambient = join(root, "node_modules/optional-package");
        await fixturePackage(
          ambient,
          "optional-package",
          {},
          'module.exports="host";',
        );
        expect(
          createRequire(join(source, "package.json")).resolve(
            "optional-package/package.json",
          ),
        ).toBe(join(ambient, "package.json"));
        await materializePackage(source, destination, installation);
        await expect(
          lstat(join(destination, "node_modules/optional-package")),
        ).rejects.toMatchObject({ code: "ENOENT" });
        expect(createRequire(import.meta.url)(destination)).toBe("app");
      },
    );
  },
);

it("still rejects a required dependency that resolves outside the prepared installation", async () => {
  await withInstallation(
    async ({ root, installation, source, destination }) => {
      await fixturePackage(source, "app", {
        dependencies: { "optional-package": "1" },
      });
      await fixturePackage(
        join(root, "node_modules/optional-package"),
        "optional-package",
      );
      await expect(
        materializePackage(source, destination, installation),
      ).rejects.toThrow("Plugin dependency escapes its prepared installation");
    },
  );
});

it.each(["dependency", "peer"])(
  "copies an installed optional %s and remains usable after source relocation",
  async (kind) => {
    await withInstallation(
      async ({ root, installation, source, destination }) => {
        await fixturePackage(
          source,
          "app",
          optionalManifest(kind),
          'module.exports=require("optional-package");',
        );
        await fixturePackage(
          join(installation, "node_modules/optional-package"),
          "optional-package",
          {},
          'module.exports="prepared";',
        );
        await fixturePackage(
          join(root, "node_modules/optional-package"),
          "optional-package",
          {},
          'module.exports="host";',
        );
        await materializePackage(source, destination, installation);
        await rename(installation, join(root, "unavailable-source"));
        expect(
          (
            await lstat(join(destination, "node_modules/optional-package"))
          ).isSymbolicLink(),
        ).toBe(false);
        expect(createRequire(import.meta.url)(destination)).toBe("prepared");
      },
    );
  },
);

it("still rejects an installed optional dependency linked outside the preparation boundary", async () => {
  await withInstallation(
    async ({ root, installation, source, destination }) => {
      await fixturePackage(source, "app", optionalManifest("dependency"));
      const outside = join(root, "outside");
      await fixturePackage(outside, "optional-package");
      await symlink(
        outside,
        join(installation, "node_modules/optional-package"),
        process.platform === "win32" ? "junction" : "dir",
      );
      await expect(
        materializePackage(source, destination, installation),
      ).rejects.toThrow("Plugin dependency escapes its prepared installation");
    },
  );
});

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
