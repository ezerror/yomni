import { toolProviderFixture } from "../../../tools/test-fixtures/tool-provider-client";
import { readPluginManifest } from "../../../packages/plugin-host/src/testing";
const manifest = readPluginManifest(new URL("..", import.meta.url));
import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  started: [] as number[],
  release: [] as (() => void)[],
  closed: [] as number[],
}));
vi.mock("@yomni/plugin-sdk/browser", () => ({
  scanBrowsers: vi.fn(),
  BrowserDriver: class {
    id = state.release.length;
    gate = new Promise<void>((resolve) => {
      state.release.push(resolve);
    });
    async withPage() {
      state.started.push(this.id);
      await this.gate;
      return { text: "page" };
    }
    async close() {
      state.closed.push(this.id);
    }
  },
}));
vi.mock("../src/config", () => ({
  config: {},
  settings: async () => ({ timeoutMs: 30000, blocked: [] }),
}));
vi.mock("../src/diagnostics", () => ({
  SearchDiagnostics: class {
    operation() {
      return () => {};
    }
  },
}));
import { activate, deactivate } from "../src/index";

it("runs four webpage reads on separate browser lanes and closes every lane", async () => {
  let contributions: Awaited<ReturnType<typeof activate>>;
  const host = {
    pluginId: "yomni.websearch",
    storagePath: "unused",
    grantedPermissions: new Set(manifest.permissions),
    signal: new AbortController().signal,
    command: (context: any) => ({
      execute: (id: string, input: unknown) =>
        contributions!
          .commands!.find((command) => command.id === id)!
          .run(input, {
            context,
            request: { id, sessionId: context.sessionId, locale: "en" },
          }),
    }),
  };
  const provider = await toolProviderFixture(activate, host, manifest);
  contributions = provider.contributions;
  expect(
    (
      await provider.catalog({
        sessionId: "s",
        runId: "r",
        signal: host.signal,
      })
    ).definitions.find((tool) => tool.id === "web_fetch")!.concurrency,
  ).toBe("independent-read");
  const work = Array.from({ length: 4 }, (_, index) =>
    provider.invoke(
      "web_fetch",
      { url: `https://example.com/${index}` },
      { sessionId: "s", runId: "r", signal: new AbortController().signal },
    ),
  );
  try {
    await vi.waitFor(() => expect(state.started).toEqual([0, 1, 2, 3]));
  } finally {
    state.release.forEach((release) => release());
    await Promise.all(work);
    await deactivate();
  }
  expect(state.closed.sort()).toEqual([0, 1, 2, 3]);
});
