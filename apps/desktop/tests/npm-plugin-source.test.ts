import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { fetchNpmPlugin } from "../src/main/plugins/packages/npm-source";
const bytes = Buffer.from("verified npm bytes");
const metadata = {
  name: "@example/plugin",
  version: "1.0.0",
  type: "module",
  exports: "./index.js",
  yomni: {
    id: "example.plugin",
    apiVersion: 1,
    runtime: "node",
    manifest: "./yomni-manifest.json",
  },
  dist: {
    tarball: "https://registry.example/plugin.tgz",
    integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64"),
  },
};
afterEach(() => vi.unstubAllGlobals());
function registry(value = metadata, archive = bytes) {
  const fetcher = vi.fn(async (url: URL) =>
    url.pathname.endsWith(".tgz")
      ? new Response(archive)
      : new Response(JSON.stringify(value)),
  );
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
it("checks exact registry identity and SHA-512 before returning plugin bytes", async () => {
  const fetcher = registry();
  const result = await fetchNpmPlugin(
    metadata.name,
    metadata.version,
    "https://registry.example/",
    new AbortController().signal,
  );
  expect(result.archive).toEqual(bytes);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0]?.[0].pathname).toBe(
    "/@example%2Fplugin/1.0.0".replace("@", "%40"),
  );
});
it("rejects metadata identity mismatch before requesting the archive", async () => {
  const fetcher = registry({ ...metadata, version: "2.0.0" });
  await expect(
    fetchNpmPlugin(
      metadata.name,
      metadata.version,
      "https://registry.example/",
      new AbortController().signal,
    ),
  ).rejects.toThrow("identity mismatch");
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("rejects substituted download bytes", async () => {
  registry(metadata, Buffer.from("changed"));
  await expect(
    fetchNpmPlugin(
      metadata.name,
      metadata.version,
      "https://registry.example/",
      new AbortController().signal,
    ),
  ).rejects.toThrow("integrity mismatch");
});
it("does not follow a package-provided download origin", async () => {
  registry({
    ...metadata,
    dist: { ...metadata.dist, tarball: "https://other.example/plugin.tgz" },
  });
  await expect(
    fetchNpmPlugin(
      metadata.name,
      metadata.version,
      "https://registry.example/",
      new AbortController().signal,
    ),
  ).rejects.toThrow("origin");
});
it("accepts complete registry metadata and honours cancellation before fetching", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) =>
      url.pathname.endsWith(".tgz")
        ? new Response(bytes)
        : new Response(
            " ".repeat(2 * 1024 * 1024 + 1) + JSON.stringify(metadata),
          ),
    ),
  );
  await expect(
    fetchNpmPlugin(
      metadata.name,
      metadata.version,
      "https://registry.example/",
      new AbortController().signal,
    ),
  ).resolves.toMatchObject({ archive: bytes });
  const signal = AbortSignal.abort();
  await expect(
    fetchNpmPlugin(
      metadata.name,
      metadata.version,
      "https://registry.example/",
      signal,
    ),
  ).rejects.toThrow();
});
