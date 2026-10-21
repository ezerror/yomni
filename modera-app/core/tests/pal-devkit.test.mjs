import { it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stagePalDevkit } from "../tools/plugin-build/stage-pal-devkit.mjs";
import {
  loadCompositionLayers,
  setLayerEnabled,
} from "../apps/desktop/src/main/plugins/composition-store";
import {
  installRemoteWorkspaceTransport,
  remoteTransport,
} from "../packages/plugin-sdk/src/workspace-transport";

it("stages PAL packages from one implementation without leaking source build hooks", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-devkit-"));
  try {
    const source = join(root, "source");
    await mkdir(join(source, "dist"), { recursive: true });
    const original =
      'import "@modera/contracts"; globalThis.__moderaTrustedRenderer; window.moderaPlugin; /@modera\\/ui/';
    await writeFile(join(source, "dist/index.js"), original);
    await writeFile(
      join(source, "package.json"),
      JSON.stringify({
        name: "@modera/plugin-build",
        version: "0.1.0",
        files: ["dist"],
        scripts: { prepack: "invalid" },
        devDependencies: { unused: "*" },
        dependencies: { "@modera/contracts": "0.1.0" },
        bin: { "modera-plugin-build": "dist/index.js" },
      }),
    );
    const [target] = await stagePalDevkit([source], join(root, "staged"));
    const manifest = JSON.parse(
      await readFile(join(target, "package.json"), "utf8"),
    );
    expect(manifest.name).toBe("@pal/plugin-build");
    expect(manifest.dependencies).toEqual({ "@pal/contracts": "0.1.0" });
    expect(manifest.bin).toEqual({ "pal-plugin-build": "dist/index.js" });
    expect(manifest.scripts).toBeUndefined();
    expect(manifest.devDependencies).toBeUndefined();
    expect(await readFile(join(target, "dist/index.js"), "utf8")).toBe(
      original
        .replaceAll("@modera/", "@pal/")
        .replaceAll("@modera\\/", "@pal\\/")
        .replaceAll("__moderaTrustedRenderer", "__palTrustedRenderer")
        .replaceAll("moderaPlugin", "palPlugin"),
    );
    expect(await readFile(join(source, "dist/index.js"), "utf8")).toBe(
      original,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("shares only the PAL SSH transport and never installs the retired symbol", () => {
  const transport = {
    file: async () => null,
    spawn: () => {
      throw new Error("unused");
    },
    pty: async () => {
      throw new Error("unused");
    },
  };
  const dispose = installRemoteWorkspaceTransport(transport);
  try {
    expect(remoteTransport()).toBe(transport);
    expect(
      globalThis[Symbol.for("modera.workspace-transport.v1")],
    ).toBeUndefined();
    expect(() => installRemoteWorkspaceTransport(transport)).toThrow(
      "already installed",
    );
  } finally {
    dispose();
  }
  expect(() => remoteTransport()).toThrow("unavailable");
});
it("does not rewrite old composition identifiers or import old enablement", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-current-composition-"));
  try {
    const path = join(root, "config.yml");
    await writeFile(
      path,
      "version: 1\nprofiles:\n  default:\n    plugins:\n      modera.pets:\n        enabled: true\n",
    );
    const document = (await loadCompositionLayers({ global: path }))[0]
      .document;
    expect(document.profiles.default.plugins["pal.pets"]).toBeUndefined();
    await setLayerEnabled(path, "default", "pal.pets", false);
    expect(await readFile(path, "utf8")).toContain("modera.pets");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
