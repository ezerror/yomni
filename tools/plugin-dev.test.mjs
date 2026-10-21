import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  developmentComposition,
  resolvePlugin,
  startPluginDev,
  resolveAllDevelopmentPlugins,
  isPluginSourceChange,
  runPluginTasks,
  parsePluginConcurrency,
} from "./plugin-dev.mjs";

test("plugin concurrency accepts an explicit positive limit", () => {
  assert.deepEqual(
    parsePluginConcurrency(["--concurrency", "2", "--dry-run"], ""),
    {
      args: ["--dry-run"],
      concurrency: 2,
    },
  );
  assert.deepEqual(parsePluginConcurrency(["--concurrency=8"], ""), {
    args: [],
    concurrency: 8,
  });
  for (const value of ["0", "-1", "1.5", "65", "abc"])
    assert.throws(
      () => parsePluginConcurrency([`--concurrency=${value}`], ""),
      /integer from 1 to 64/,
    );
});

test("plugin tasks run concurrently with a fixed limit", async () => {
  let active = 0;
  let peak = 0;
  const releases = [];
  const work = runPluginTasks(
    [1, 2, 3],
    async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => releases.push(resolve));
      active--;
    },
    2,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(peak, 2);
  releases.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(peak, 2);
  for (const release of releases) release();
  await work;
});

test("Pi development selects the runtime without changing the original binding", () => {
  const config = {
    profiles: {
      default: {
        plugins: { "pal.default-agent": { enabled: true } },
        services: {
          host: {
            agent: {
              provider: "pal.default-agent",
              service: "pal.default-agent.runtime",
            },
            other: { provider: "other", service: "other" },
          },
        },
      },
    },
  };
  const result = developmentComposition(config, "modera.pi-agent");
  assert.deepEqual(result.profiles.default.services.host.agent, {
    provider: "modera.pi-agent",
    service: "modera.pi-agent.runtime",
  });
  assert.deepEqual(
    result.profiles.default.services.host.other,
    config.profiles.default.services.host.other,
  );
  assert.equal(
    config.profiles.default.services.host.agent.provider,
    "pal.default-agent",
  );
  assert.deepEqual(result.profiles.default.plugins["modera.pi-agent"], {
    enabled: true,
  });
});

test("independent plugin names, ids and paths resolve to the same repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-dev-test-"));
  try {
    const host = join(root, "modera"),
      plugin = join(root, "plugins/pal-fixture-board");
    await mkdir(plugin, { recursive: true });
    await writeFile(
      join(plugin, "plugin.json"),
      JSON.stringify({ id: "pal.fixture-board" }),
    );
    for (const value of [
      "fixture-board",
      "pal-fixture-board",
      "pal.fixture-board",
      plugin,
    ]) {
      assert.equal(resolvePlugin(value, host), plugin);
      assert.deepEqual(await startPluginDev(value, host, { dryRun: true }), {
        host,
        directory: plugin,
        id: "pal.fixture-board",
      });
    }
    assert.throws(() => resolvePlugin("missing", host), /Plugin not found/);
    for (const userDir of ["default", "new", join(root, "custom data")]) {
      const result = await startPluginDev("fixture-board", host, {
        args: ["--user-dir", userDir],
        dryRun: true,
      });
      assert.equal(result.userDir, userDir);
    }
    await assert.rejects(
      startPluginDev("fixture-board", host, {
        args: ["--user-dir"],
        dryRun: true,
      }),
      /requires default, new/,
    );
    await assert.rejects(
      startPluginDev("fixture-board", host, {
        args: ["--plugins-dir", root],
        dryRun: true,
      }),
      /cannot be combined/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("development enables the exact plugin without rewriting other IDs or the source composition", () => {
  const config = {
    profiles: {
      default: {
        plugins: {
          "example.unrelated": { enabled: true },
          "pal.fixture-board": { enabled: false, config: { keep: true } },
        },
      },
      minimal: { plugins: {} },
    },
  };
  const result = developmentComposition(config, "pal.filesystem");
  assert.deepEqual(result.profiles.default.plugins["example.unrelated"], {
    enabled: true,
  });
  assert.deepEqual(result.profiles.default.plugins["pal.filesystem"], {
    enabled: true,
  });
  assert.equal(
    config.profiles.default.plugins["example.unrelated"].enabled,
    true,
  );
  const fixtureBoard = developmentComposition(config, "pal.fixture-board");
  assert.deepEqual(fixtureBoard.profiles.default.plugins["pal.fixture-board"], {
    enabled: true,
    config: { keep: true },
  });
  assert.deepEqual(fixtureBoard.profiles.minimal, config.profiles.minimal);
});

test("all plugins include optional local repositories, skip non-plugin directories and preserve the default agent", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-dev-all-"));
  try {
    const host = join(root, "modera");
    for (const name of ["pets", "pi-agent", "filesystem"]) {
      const directory = join(root, "plugins", `plugin-${name}`);
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, "plugin.json"),
        JSON.stringify({ id: `modera.${name}` }),
      );
    }
    await mkdir(join(root, "plugins", "plugin-empty"));
    await mkdir(join(root, "plugins", ".abandoned"));
    const result = await startPluginDev("all", host, { dryRun: true });
    assert.equal(
      (
        await startPluginDev("all", host, {
          args: ["--user-dir=default"],
          dryRun: true,
        })
      ).userDir,
      "default",
    );
    assert.deepEqual(
      result.plugins.map((item) => item.id),
      ["modera.filesystem", "modera.pets", "modera.pi-agent"],
    );
    const config = {
      profiles: {
        default: {
          plugins: { "example.unrelated": { enabled: true } },
          services: {
            host: {
              agent: {
                provider: "pal.default-agent",
                service: "pal.default-agent.runtime",
              },
            },
          },
        },
      },
    };
    const composed = result.plugins.reduce(
      (value, item) =>
        developmentComposition(value, item.id, { selectAgent: false }),
      config,
    );
    assert.equal(
      composed.profiles.default.services.host.agent.provider,
      "pal.default-agent",
    );
    assert.equal(
      composed.profiles.default.plugins["modera.pets"].enabled,
      true,
    );
    assert.deepEqual(composed.profiles.default.plugins["example.unrelated"], {
      enabled: true,
    });
    assert.equal(
      config.profiles.default.plugins["example.unrelated"].enabled,
      true,
    );
    const duplicate = join(root, "plugins", "plugin-duplicate");
    await mkdir(duplicate);
    await writeFile(
      join(duplicate, "plugin.json"),
      JSON.stringify({ id: "modera.pets" }),
    );
    await assert.rejects(
      resolveAllDevelopmentPlugins(host),
      /duplicate plugin ID/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plugin screenshots and generated caches do not restart development", () => {
  for (const name of [
    ".test-cache/modera-desktop/settings.png",
    "dist/index.cjs",
    "upstream/node_modules/a.js",
    "upstream/tsconfig.app.tsbuildinfo",
    "artifacts/snapshot.png",
  ])
    assert.equal(isPluginSourceChange(name), false, name);
  for (const name of [
    "plugin.json",
    "src/index.ts",
    "ui/host.css",
    "vendor/sdk.tgz",
  ])
    assert.equal(isPluginSourceChange(name), true, name);
});

test("PAL file-manager identity resolves to its independent repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-dev-test-"));
  try {
    const host = join(root, "modera");
    const plugin = join(root, "plugins/plugin-file-manager");
    await mkdir(plugin, { recursive: true });
    await writeFile(
      join(plugin, "plugin.json"),
      JSON.stringify({ id: "pal.file-manager" }),
    );
    assert.deepEqual(
      await startPluginDev("pal.file-manager", host, { dryRun: true }),
      {
        host,
        directory: plugin,
        id: "pal.file-manager",
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
