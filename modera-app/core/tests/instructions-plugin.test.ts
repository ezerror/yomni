import { pluginPath } from "../tools/workspace-paths.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import type { PluginModule } from "@modera/contracts";
import type { PluginSource } from "@modera/plugin-host";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";

const pluginSource = pluginPath("instructions");

const request = (workspacePath?: string) => ({
  ...(workspacePath ? { workspacePath } : {}),
  projectId: "p",
  sessionId: "s",
  runId: "r",
  signal: new AbortController().signal,
});

let fixture: {
  source: PluginSource;
  module: PluginModule;
  dispose: () => Promise<void>;
};

/**
 * Copies the plugin out of the repository, builds it there and loads it through
 * the local-plugin path. Nothing about this fixture depends on the host's
 * source tree, which is the property the split has to guarantee.
 */
beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-plugin-"));
  const directory = join(root, "instructions");
  await cp(pluginSource, directory, {
    recursive: true,
    filter: (path) => !path.includes(`${sep}dist`),
  });
  await buildPlugin(directory);
  const source = await localPluginSource(directory);
  fixture = {
    source,
    module: await source.load(),
    dispose: () => rm(root, { recursive: true, force: true }),
  };
});

afterAll(async () => {
  await fixture.dispose();
});

async function contribute(workspacePath?: string) {
  const contributions = await fixture.module.activate({} as never);
  return contributions?.promptSections?.[0]?.provide(request(workspacePath));
}

async function workspace(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "modera-instructions-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("project instructions plugin", () => {
  it("loads from a built plugin directory with no host-side import", () => {
    // A directory plugin carries no source marker: there is no privileged
    // "builtin" kind left for the host to branch on.
    expect(fixture.source).not.toHaveProperty("source");
    expect(fixture.source.resourcePath).toBeDefined();
    expect(typeof fixture.module.activate).toBe("function");
  });

  it("takes its identity and permissions from plugin.json", () => {
    expect(fixture.source.manifest.id).toBe("modera.instructions");
    expect(fixture.source.manifest.permissions).toEqual(["workspace.read"]);
    expect(fixture.source.manifest.main).toBe("dist/index.cjs");
  });

  it("contributes every convention file it finds, attributed by filename", async () => {
    await workspace(async (root) => {
      await writeFile(join(root, "AGENTS.md"), "本项目用 pnpm");
      await writeFile(join(root, "CLAUDE.md"), "提交信息用中文");
      expect(await contribute(root)).toEqual([
        { id: "AGENTS.md", source: "AGENTS.md", text: "本项目用 pnpm" },
        { id: "CLAUDE.md", source: "CLAUDE.md", text: "提交信息用中文" },
      ]);
    });
  });

  it("ignores missing, empty and oversized files", async () => {
    await workspace(async (root) => {
      await writeFile(join(root, "AGENTS.md"), "   \n  ");
      await writeFile(join(root, "CLAUDE.md"), "x".repeat(256 * 1024 + 1));
      expect(await contribute(root)).toEqual([]);
    });
  });

  it("returns nothing when the run has no workspace path", async () => {
    expect(await contribute()).toEqual([]);
  });
});
