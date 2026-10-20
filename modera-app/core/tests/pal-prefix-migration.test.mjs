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

it("migrates service owners and bindings while preserving current alias overrides", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-services-"));
  try {
    const path = join(root, "config.yml");
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        profiles: {
          default: {
            services: {
              "pal.pets": {
                active: { provider: "other", service: "other.runtime" },
              },
              "modera.pets": {
                active: {
                  provider: "modera.default-agent",
                  service: "modera.default-agent.runtime",
                },
                fallback: {
                  provider: "modera.default-agent",
                  service: "modera.default-agent.runtime",
                },
              },
            },
          },
        },
      }),
    );
    const expected = {
      "pal.pets": {
        active: { provider: "other", service: "other.runtime" },
        fallback: {
          provider: "pal.default-agent",
          service: "pal.default-agent.runtime",
        },
      },
    };
    expect(
      (await loadCompositionLayers({ global: path }))[0].document.profiles
        .default.services,
    ).toEqual(expected);
    await setLayerEnabled(path, "default", "pal.pets", true);
    expect(
      (await loadCompositionLayers({ global: path }))[0].document.profiles
        .default.services,
    ).toEqual(expected);
    expect(await readFile(path, "utf8")).not.toContain("modera.default-agent");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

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

it("preserves legacy disable/config overrides, gives new keys precedence and clears without resurrection", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-composition-"));
  try {
    const path = join(root, "config.yml");
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        profiles: {
          default: {
            plugins: {
              "modera.file-manager": {
                enabled: false,
                config: { legacy: true },
              },
              "pal.file-manager": { config: { current: true } },
            },
          },
        },
      }),
    );
    const [layer] = await loadCompositionLayers({ global: path });
    expect(layer.document.profiles.default.plugins).toEqual({
      "pal.file-manager": {
        enabled: false,
        config: { legacy: true, current: true },
      },
    });
    await setLayerEnabled(path, "default", "pal.file-manager", true);
    expect(
      (await loadCompositionLayers({ global: path }))[0].document.profiles
        .default.plugins["pal.file-manager"].enabled,
    ).toBe(true);
    await setLayerEnabled(path, "default", "pal.file-manager", null);
    const saved = await readFile(path, "utf8");
    expect(saved).not.toContain("modera.file-manager");
    expect(
      (await loadCompositionLayers({ global: path }))[0].document.profiles
        .default.plugins["pal.file-manager"].enabled,
    ).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("shares and cleans one SSH transport across both SDK prefixes", () => {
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
    expect(globalThis[Symbol.for("modera.workspace-transport.v1")]).toBe(
      transport,
    );
    expect(globalThis[Symbol.for("pal.workspace-transport.v1")]).toBe(
      transport,
    );
    expect(() => installRemoteWorkspaceTransport(transport)).toThrow(
      "already installed",
    );
  } finally {
    dispose();
  }
  expect(globalThis[Symbol.for("pal.workspace-transport.v1")]).toBeUndefined();
  expect(
    globalThis[Symbol.for("modera.workspace-transport.v1")],
  ).toBeUndefined();
});

it("migrates terminal settings and disabled state without transferring authorization", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-terminal-config-"));
  try {
    const path = join(root, "config.yml");
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        profiles: {
          default: {
            plugins: {
              "modera.terminal": { enabled: false, config: { fontSize: 15 } },
              "pal.terminal": { config: { fontSize: 16 } },
            },
          },
        },
      }),
    );
    const [layer] = await loadCompositionLayers({ global: path });
    expect(layer.document.profiles.default.plugins).toEqual({
      "pal.terminal": { enabled: false, config: { fontSize: 16 } },
    });
    await setLayerEnabled(path, "default", "pal.terminal", null);
    expect(await readFile(path, "utf8")).not.toContain("modera.terminal");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
