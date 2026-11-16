import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { readPluginManifest } from "../../../packages/plugin-host/src/testing";
const manifest = readPluginManifest(new URL("..", import.meta.url));
import { fixtureCommands } from "./command-fixture";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { activate as search } from "../src";

it("Search skips generated directories, matches literal text and rejects out-of-root paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-search-test-"));
  try {
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "code.ts"), "one\nfind [this]\nthree");
    await writeFile(join(root, "node_modules", "skip.txt"), "find [this]");
    const provider = await toolProviderFixture(
      search,
      {
        command: fixtureCommands,
        pluginId: "search",
        storagePath: root,
        grantedPermissions: new Set(["yomni.fs.read"]),
        signal: new AbortController().signal,
      },
      manifest,
    );
    const execute = (
      input: unknown,
      context: import("@yomni/contracts").ToolContext,
    ) => provider.invoke("grep_search", input, context);
    const context = {
      workspacePath: root,
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    expect(await execute({ pattern: "[this]" }, context)).toMatchObject({
      matches: [{ path: "code.ts", line: 2 }],
      truncated: false,
    });
    await expect(
      execute({ pattern: "anything", path: ".." }, context),
    ).rejects.toThrow("outside");
    await expect(
      execute({ pattern: "x" }, { ...context, signal: AbortSignal.abort() }),
    ).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
