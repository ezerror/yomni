import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  developmentComposition,
  resolvePlugin,
  startPluginDev,
} from "./plugin-dev.mjs";

test("independent plugin names, ids and paths resolve to the same repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-dev-test-"));
  try {
    const host = join(root, "modera"),
      plugin = join(root, "plugins/plugin-kanban");
    await mkdir(plugin, { recursive: true });
    await writeFile(
      join(plugin, "plugin.json"),
      JSON.stringify({ id: "modera.kanban" }),
    );
    for (const value of ["kanban", "plugin-kanban", "modera.kanban", plugin]) {
      assert.equal(resolvePlugin(value, host), plugin);
      assert.deepEqual(await startPluginDev(value, host, { dryRun: true }), {
        host,
        directory: plugin,
        id: "modera.kanban",
      });
    }
    assert.throws(() => resolvePlugin("missing", host), /Plugin not found/);
    await assert.rejects(
      startPluginDev("kanban", host, {
        args: ["--plugins-dir", root],
        dryRun: true,
      }),
      /cannot be combined/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("filesystem replaces legacy workspace without changing the source composition", () => {
  const config = {
    profiles: {
      default: {
        plugins: {
          "modera.workspace": { enabled: true },
          "modera.kanban": { enabled: false, config: { keep: true } },
        },
      },
      minimal: { plugins: {} },
    },
  };
  const result = developmentComposition(config, "modera.filesystem");
  assert.equal(result.profiles.default.plugins["modera.workspace"], undefined);
  assert.deepEqual(result.profiles.default.plugins["modera.filesystem"], {
    enabled: true,
  });
  assert.equal(
    config.profiles.default.plugins["modera.workspace"].enabled,
    true,
  );
  const kanban = developmentComposition(config, "modera.kanban");
  assert.deepEqual(kanban.profiles.default.plugins["modera.kanban"], {
    enabled: true,
    config: { keep: true },
  });
  assert.deepEqual(kanban.profiles.minimal, config.profiles.minimal);
});
