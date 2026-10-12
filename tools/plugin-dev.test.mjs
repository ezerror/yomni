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

test("Pi development selects the runtime without changing the original binding", () => {
  const config = {
    profiles: {
      default: {
        plugins: { "modera.default-agent": { enabled: true } },
        services: {
          host: {
            agent: {
              provider: "modera.default-agent",
              service: "modera.default-agent.runtime",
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
    "modera.default-agent",
  );
  assert.deepEqual(result.profiles.default.plugins["modera.pi-agent"], {
    enabled: true,
  });
});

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
