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
import {
  materializePackage,
  sharedBundledZod,
} from "../tools/distribution/materialize-package.mjs";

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
  const root = await mkdtemp(join(tmpdir(), "yomni-materialize-optional-"));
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

it.each([
  "identical",
  "local build",
  "different version",
  "missing host",
  "standalone install",
])("resolves the correct Zod package for a %s", async (scenario) => {
  await withInstallation(
    async ({ root, installation, source, destination }) => {
      const modules = join(root, "node_modules");
      const shared = join(modules, "zod");
      const original = join(installation, "node_modules/zod");
      await fixturePackage(source, "app", { dependencies: { zod: "*" } });
      await fixturePackage(original, "zod");
      await writeFile(join(original, "schema.json"), "private");
      if (scenario !== "missing host") {
        await fixturePackage(shared, "zod", {
          version: scenario === "different version" ? "2.0.0" : "1.0.0",
        });
        await writeFile(
          join(shared, "schema.json"),
          scenario === "local build" ? "changed" : "private",
        );
      }
      const matches =
        scenario === "standalone install"
          ? undefined
          : await sharedBundledZod(modules);
      await materializePackage(source, destination, installation, matches);
      const resolved = createRequire(join(destination, "package.json")).resolve(
        "zod/package.json",
      );
      const expected =
        scenario === "identical"
          ? shared
          : join(destination, "node_modules/zod");
      expect(resolved).toBe(join(expected, "package.json"));
      expect(await readFile(join(expected, "schema.json"), "utf8")).toBe(
        "private",
      );
      expect(await readFile(join(original, "schema.json"), "utf8")).toBe(
        "private",
      );
    },
  );
});

const optionalManifest = (kind) =>
  kind === "dependency"
    ? { optionalDependencies: { "optional-package": "1" } }
    : {
        peerDependencies: { "optional-package": "1" },
        peerDependenciesMeta: { "optional-package": { optional: true } },
      };

it("copies installed packages that share a name with a Node builtin", async () => {
  await withInstallation(async ({ installation, source, destination }) => {
    await fixturePackage(
      source,
      "app",
      { dependencies: { process: "1" } },
      'module.exports = require("process/");',
    );
    await fixturePackage(
      join(installation, "node_modules/process"),
      "process",
      {},
      'module.exports = "packaged process shim";',
    );
    await materializePackage(source, destination, installation);
    expect(createRequire(import.meta.url)(destination)).toBe(
      "packaged process shim",
    );
  });
});

it("still accepts a builtin dependency without an installed package", async () => {
  await withInstallation(async ({ installation, source, destination }) => {
    await fixturePackage(
      source,
      "app",
      { dependencies: { fs: "1" } },
      'module.exports = typeof require("fs").readFile;',
    );
    await materializePackage(source, destination, installation);
    expect(createRequire(import.meta.url)(destination)).toBe("function");
  });
});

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
      ).rejects.toThrow("Prepared plugin dependency missing: optional-package");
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

it.each([true, false])(
  "keeps ancestor host packages outside the prepared graph (optional=%s)",
  async (optional) => {
    const root = await mkdtemp(join(tmpdir(), "yomni-materialize-peer-"));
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
  const root = await mkdtemp(join(tmpdir(), "yomni-materialize-"));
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

it("shares one prepared dependency and preserves its module identity across sibling packages", async () => {
  await withInstallation(async ({ installation, source, destination }) => {
    const modules = join(installation, "node_modules");
    await fixturePackage(
      source,
      "app",
      { dependencies: { left: "1", right: "1" } },
      'module.exports = [require("left"), require("right")];',
    );
    for (const name of ["left", "right"]) {
      await fixturePackage(
        join(modules, name),
        name,
        { dependencies: { shared: "1" } },
        'module.exports = require("shared");',
      );
    }
    await fixturePackage(
      join(modules, "shared"),
      "shared",
      {},
      'module.exports = { name: "shared" };',
    );

    await materializePackage(source, destination, installation);

    const [left, right] = createRequire(import.meta.url)(destination);
    expect(left).toBe(right);
    await expect(
      lstat(join(destination, "node_modules/shared/package.json")),
    ).resolves.toBeTruthy();
    for (const name of ["left", "right"])
      await expect(
        lstat(join(destination, "node_modules", name, "node_modules/shared")),
      ).rejects.toMatchObject({ code: "ENOENT" });
  });
});

it("preserves an absent optional dependency when a sibling can resolve it", async () => {
  await withInstallation(async ({ installation, source, destination }) => {
    const modules = join(installation, "node_modules");
    await fixturePackage(
      source,
      "app",
      { dependencies: { left: "1", right: "1" } },
      'module.exports = [require("left"), require("right")];',
    );
    await fixturePackage(
      join(modules, "left"),
      "left",
      { optionalDependencies: { maybe: "1" } },
      'module.exports = require("maybe");',
    );
    await fixturePackage(
      join(modules, "right"),
      "right",
      { optionalDependencies: { maybe: "1" } },
      'try { module.exports = require("maybe"); } catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; module.exports = "absent"; }',
    );
    await fixturePackage(
      join(modules, "left/node_modules/maybe"),
      "maybe",
      {},
      'module.exports = "installed";',
    );

    await materializePackage(source, destination, installation);

    expect(createRequire(import.meta.url)(destination)).toEqual([
      "installed",
      "absent",
    ]);
  });
});

it("ignores optional dependencies and peers found only in an ancestor host installation", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-materialize-optional-"));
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
  const root = await mkdtemp(join(tmpdir(), "yomni-materialize-required-"));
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
  const root = await mkdtemp(join(tmpdir(), "yomni-materialize-link-"));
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
