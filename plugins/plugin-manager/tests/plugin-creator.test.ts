import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { PluginContext, ToolContext } from "@yomni/contracts";
import { pluginCreator } from "../src/plugin-creator";
import { pluginTemplate } from "../src/plugin-template";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (!relative(resolve(tmpdir()), root).startsWith("yomni-creator-"))
      throw new Error("Invalid cleanup target");
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture(call = vi.fn()) {
  const storagePath = await mkdtemp(join(tmpdir(), "yomni-creator-"));
  roots.push(storagePath);
  const signal = new AbortController().signal;
  const host = {
    pluginId: "yomni.plugin-manager",
    storagePath,
    signal,
    services: { pluginCatalog: { call }, pluginManagement: { call } },
  } as unknown as PluginContext;
  const contributions = await pluginCreator(host);
  return {
    tool: contributions.tools![0]!,
    context: { sessionId: "session", runId: "run", signal } as ToolContext,
    call,
  };
}

it("keeps tool preparation read-only and reviews permissions from the package's actual declaration path", async () => {
  const { tool, context, call } = await fixture();
  const files: Record<string, string> = pluginTemplate(
    "frontend",
    "local.review",
    "Review",
  );
  const pkg = JSON.parse(files["package.json"]!);
  pkg.yomni.manifest = "./metadata/declaration.json";
  files["package.json"] = JSON.stringify(pkg);
  files["metadata/declaration.json"] = JSON.stringify({
    title: "Review",
    permissions: ["yomni.fs.read"],
  });
  delete files["yomni-manifest.json"];
  const prepared = await tool.prepare!(
    { action: "install", sources: files },
    context,
  );
  expect(prepared.preview).toMatchObject({
    title: "Review",
    permissions: ["yomni.fs.read"],
  });
  expect(call).not.toHaveBeenCalled();
});

it("reports compiler failures without invoking deployment", async () => {
  const call = vi
    .fn()
    .mockResolvedValue({
      id: "revision",
      status: "failed",
      checks: [{ passed: false, detail: "Missing frontend entry" }],
    });
  const { tool, context } = await fixture(call);
  const result = await tool.execute(
    { action: "install", sources: {} },
    context,
  );
  expect(result).toMatchObject({ status: "failed" });
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0]![0]).toBe("prepareRevision");
});
