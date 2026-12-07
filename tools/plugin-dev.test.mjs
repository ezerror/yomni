import { writePluginPackage } from "./test-plugin-package.mjs";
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

test("development enablement preserves explicit service bindings for every plugin", () => {
  const config = {
    profiles: {
      default: {
        plugins: { "yomni.default-agent": { enabled: true } },
        services: {
          host: {
            agent: {
              provider: "yomni.default-agent",
              service: "yomni.default-agent.runtime",
            },
            other: { provider: "other", service: "other" },
          },
        },
      },
    },
  };
  const result = developmentComposition(config, "example.agent");
  assert.deepEqual(result.profiles.default.services.host.agent, {
    provider: "yomni.default-agent",
    service: "yomni.default-agent.runtime",
  });
  assert.deepEqual(
    result.profiles.default.services.host.other,
    config.profiles.default.services.host.other,
  );
  assert.equal(
    config.profiles.default.services.host.agent.provider,
    "yomni.default-agent",
  );
  assert.deepEqual(result.profiles.default.plugins["example.agent"], {
    enabled: true,
  });
});

test("independent plugin names, ids and paths resolve to the same repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-dev-test-"));
  try {
    const host = root,
      plugin = join(root, "plugins/yomni-fixture-board");
    await mkdir(plugin, { recursive: true });
    await writePluginPackage(plugin, { id: "yomni.fixture-board" });
    for (const value of [
      "fixture-board",
      "yomni-fixture-board",
      "yomni.fixture-board",
      plugin,
    ]) {
      assert.equal(resolvePlugin(value, host), plugin);
      assert.deepEqual(await startPluginDev(value, host, { dryRun: true }), {
        host,
        directory: plugin,
        id: "yomni.fixture-board",
      });
    }
    assert.throws(
      () => resolvePlugin("missing", host),
      /Plugin source not found/,
    );
    for (const userDir of ["new", join(root, "custom data")]) {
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
      /requires new/,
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
          "yomni.fixture-board": { enabled: false, config: { keep: true } },
        },
      },
      minimal: { plugins: {} },
    },
  };
  const result = developmentComposition(config, "yomni.filesystem");
  assert.deepEqual(result.profiles.default.plugins["example.unrelated"], {
    enabled: true,
  });
  assert.deepEqual(result.profiles.default.plugins["yomni.filesystem"], {
    enabled: true,
  });
  assert.equal(
    config.profiles.default.plugins["example.unrelated"].enabled,
    true,
  );
  const fixtureBoard = developmentComposition(config, "yomni.fixture-board");
  assert.deepEqual(fixtureBoard.profiles.default.plugins["yomni.fixture-board"], {
    enabled: true,
    config: { keep: true },
  });
  assert.deepEqual(fixtureBoard.profiles.minimal, config.profiles.minimal);
});

test("all plugins include optional local repositories, skip non-plugin directories and preserve the default agent", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-dev-all-"));
  try {
    const host = root;
    for (const name of ["pets", "model-cli", "filesystem"]) {
      const directory = join(root, "plugins", `plugin-${name}`);
      await mkdir(directory, { recursive: true });
      await writePluginPackage(directory, { id: `yomni.${name}` });
    }
    await mkdir(join(root, "plugins", "plugin-empty"));
    await mkdir(join(root, "plugins", ".abandoned"));
    const result = await startPluginDev("all", host, { dryRun: true });
    assert.equal(
      (
        await startPluginDev("all", host, {
          args: ["--user-dir=new"],
          dryRun: true,
        })
      ).userDir,
      "new",
    );
    assert.deepEqual(
      result.plugins.map((item) => item.id),
      ["yomni.filesystem", "yomni.model-cli", "yomni.pets"],
    );
    const config = {
      profiles: {
        default: {
          plugins: { "example.unrelated": { enabled: true } },
          services: {
            host: {
              agent: {
                provider: "yomni.default-agent",
                service: "yomni.default-agent.runtime",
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
      "yomni.default-agent",
    );
    assert.equal(composed.profiles.default.plugins["yomni.pets"].enabled, true);
    assert.deepEqual(composed.profiles.default.plugins["example.unrelated"], {
      enabled: true,
    });
    assert.equal(
      config.profiles.default.plugins["example.unrelated"].enabled,
      true,
    );
    const duplicate = join(root, "plugins", "plugin-duplicate");
    await mkdir(duplicate);
    await writePluginPackage(duplicate, { id: "yomni.pets" });
    await assert.rejects(
      resolveAllDevelopmentPlugins(host),
      /duplicate plugin ID/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Yomni file-manager identity resolves to its independent repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-dev-test-"));
  try {
    const host = root;
    const plugin = join(root, "plugins/plugin-file-manager");
    await mkdir(plugin, { recursive: true });
    await writePluginPackage(plugin, { id: "yomni.file-manager" });
    assert.deepEqual(
      await startPluginDev("yomni.file-manager", host, { dryRun: true }),
      {
        host,
        directory: plugin,
        id: "yomni.file-manager",
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
