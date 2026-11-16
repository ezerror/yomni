import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import {
  LinkPreviewClient,
  LINK_PREVIEW_CONTRACT,
} from "@yomni/plugin-sdk/link-preview";
import { NetworkProxyClient } from "@yomni/plugin-sdk/network-proxy";
import {
  networkFetch,
  NETWORK_TRANSPORT_CONTRACT,
} from "@yomni/plugin-sdk/network-transport";
import {
  NETWORK_PROXY_QUERY_CONTRACT,
  NETWORK_PROXY_MANAGEMENT_CONTRACT,
  type NativeNetworkConfiguration,
} from "@yomni/contracts/network-proxy";
import type { PluginContext } from "@yomni/contracts/plugin";
import { networkSource } from "../src/main/platform/network-source";
const require = createRequire(import.meta.url),
  cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function fixture(html = false) {
  const root = await mkdtemp(join(tmpdir(), "network-owner-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const configurations: NativeNetworkConfiguration[] = [],
    signals: AbortSignal[] = [];
  const cancel = vi.fn(),
    pulls = vi.fn();
  const request = vi.fn(async () =>
    html
      ? new Response("<title>Real owner metadata</title>", {
          headers: { "content-type": "text/html" },
        })
      : new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                pulls();
                controller.enqueue(new TextEncoder().encode("part"));
              },
              cancel,
            },
            { highWaterMark: 0 },
          ),
          { headers: { "content-type": "text/plain" } },
        ),
  );
  const directory = fileURLToPath(
    new URL("../../../plugins/network-proxy", import.meta.url),
  );
  let runtime!: PluginRuntime, consumer!: PluginContext;
  async function open() {
    runtime = new PluginRuntime(
      [],
      () => true,
      async (id) => join(root, id),
    );
    runtime.add(
      networkSource({
        start() {},
        close: async () => {},
        status: async () => ({
          platform: "win32",
          systemProxy: "http://system.example:8080",
        }),
        configure: async (value, signal) => {
          signal.throwIfAborted();
          configurations.push(value);
          signals.push(signal);
        },
        resolveProxy: async () => "PROXY system.example:8080",
        probe: async () => ({ status: 200 }),
        fetch: request as typeof fetch,
      }),
    );
    const entry = join(directory, "dist/index.cjs");
    delete require.cache[entry];
    runtime.add({
      manifest: readPluginManifest(directory),
      load: async () => require(entry),
    });
    const previewDirectory = fileURLToPath(
        new URL("../../../plugins/link-preview", import.meta.url),
      ),
      previewEntry = join(previewDirectory, "dist/index.cjs");
    delete require.cache[previewEntry];
    runtime.add({
      manifest: readPluginManifest(previewDirectory),
      load: async () => require(previewEntry),
    });
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.network-consumer",
        name: "Network consumer",
        version: "1.0.0",
        apiVersion: 1,
        main: "test",
        permissions: [
          "yomni.network-proxy.read",
          "yomni.network-proxy.manage",
          "yomni.network.fetch",
          "yomni.link-preview.read",
        ],
        consumes: {
          preview: { ...LINK_PREVIEW_CONTRACT, autoBind: true },
          query: { ...NETWORK_PROXY_QUERY_CONTRACT, autoBind: true },
          management: { ...NETWORK_PROXY_MANAGEMENT_CONTRACT, autoBind: true },
          transport: { ...NETWORK_TRANSPORT_CONTRACT, autoBind: true },
        },
        declarations: {},
      }),
      load: async () => ({
        activate: async (host) => {
          consumer = host;
          return {};
        },
      }),
    });
    await runtime.reconcile(
      new Set([
        "yomni.native-network",
        "yomni.network-proxy",
        "yomni.link-preview",
        "example.network-consumer",
      ]),
    );
    expect(
      runtime.list().find((item) => item.manifest.id === "yomni.network-proxy")
        ?.state,
      JSON.stringify(
        runtime.list().map(({ manifest, state, error }) => ({
          id: manifest.id,
          state,
          error,
        })),
      ),
    ).toBe("active");
    return new NetworkProxyClient({
      query: consumer.services!.query!,
      management: consumer.services!.management!,
    });
  }
  const client = await open();
  cleanups.push(() => runtime.reconcile(new Set()));
  return {
    root,
    client,
    open,
    configurations,
    signals,
    request,
    pulls,
    cancel,
    runtime: () => runtime,
    preview: () => new LinkPreviewClient(consumer.services!.preview!),
    transport: () => networkFetch(consumer.services!.transport!),
  };
}
it("loads and applies owned preferences before publishing the transport and restores saved settings on restart", async () => {
  const f = await fixture();
  expect(await f.client.snapshot()).toEqual({
    settings: { mode: "system" },
    platform: "win32",
  });
  expect(f.configurations[0]).toMatchObject({
    proxy: { proxyRules: "http://system.example:8080" },
    environment: { HTTPS_PROXY: "http://system.example:8080" },
  });
  expect(await f.client.resolve("https://example.com/")).toBe(
    "http://system.example:8080",
  );
  await f.client.save({ mode: "custom", url: "http://custom.example:7890" });
  expect(await f.client.resolve("https://example.com/")).toBe(
    "http://custom.example:7890",
  );
  expect(
    JSON.parse(
      await readFile(
        join(f.root, "yomni.network-proxy/preferences.json"),
        "utf8",
      ),
    ),
  ).toEqual({ mode: "custom", url: "http://custom.example:7890" });
  await f.runtime().reconcile(new Set());
  expect(f.signals.every((signal) => signal.aborted)).toBe(true);
  const reopened = await f.open();
  expect((await reopened.snapshot()).settings).toEqual({
    mode: "custom",
    url: "http://custom.example:7890",
  });
  expect(f.configurations.at(-1)?.environment?.HTTPS_PROXY).toBe(
    "http://custom.example:7890",
  );
  expect(await reopened.test({ mode: "direct" })).toEqual({ ok: true });
});
it("uses a standard pull stream and releases the native response when the fetch body is cancelled", async () => {
  const f = await fixture(),
    fetch = f.transport();
  const response = await fetch("https://example.com/stream");
  expect(f.request).toHaveBeenCalledTimes(1);
  expect(f.pulls).not.toHaveBeenCalled();
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("part");
  expect(f.pulls).toHaveBeenCalledTimes(1);
  await reader.cancel();
  expect(f.cancel).toHaveBeenCalledTimes(1);
});

it("loads passive metadata through the packaged link-preview and configured network owners", async () => {
  const f = await fixture(true),
    client = f.preview();
  expect((await client.get("https://93.184.216.34/article")).title).toBe(
    "Real owner metadata",
  );
  expect((await client.get("https://93.184.216.34/article#hover")).title).toBe(
    "Real owner metadata",
  );
  expect(f.request).toHaveBeenCalledTimes(1);
  expect(f.request.mock.calls[0]).toEqual(
    expect.arrayContaining([
      expect.anything(),
      expect.objectContaining({ credentials: "omit", redirect: "manual" }),
    ]),
  );
});
