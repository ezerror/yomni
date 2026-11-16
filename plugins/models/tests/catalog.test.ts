import { afterEach, it, expect, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ModelCatalog } from "../src/catalog";
const paths: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const p of paths.splice(0))
    await rm(p, { recursive: true, force: true });
});
const document = {
  vendor: {
    name: "Vendor",
    models: {
      chat: {
        name: "Chat",
        limit: { context: 128000, output: 8192 },
        modalities: { input: ["text", "image"], output: ["text"] },
        capabilities: { reasoning: { supported: true } },
      },
    },
  },
};
it("retains the last good catalog when refresh fails and reloads its disk cache", async () => {
  const dir = await mkdtemp(join(tmpdir(), "yomni-catalog-"));
  paths.push(dir);
  const service = new ModelCatalog(
    join(dir, "catalog.json"),
    new AbortController().signal,
  );
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(document)))
    .mockResolvedValueOnce(new Response("{}"));
  vi.stubGlobal("fetch", fetch);
  const updated = await service.refresh();
  await expect(service.refresh()).rejects.toThrow("catalog");
  expect(await service.list()).toEqual(updated);
  expect(
    await new ModelCatalog(
      join(dir, "catalog.json"),
      new AbortController().signal,
    ).list(),
  ).toEqual(updated);
});

import { MODEL_CATALOG_URL } from "@yomni/model-catalog";
it("requests only the v2 endpoint and retains the snapshot if it fails", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(new Response("unavailable", { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const service = new ModelCatalog(
    join(tmpdir(), "yomni-failed-catalog.json"),
    new AbortController().signal,
  );
  const previous = await service.list();
  await expect(service.refresh()).rejects.toThrow("HTTP 503");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[0]).toBe(MODEL_CATALOG_URL);
  expect(await service.list()).toBe(previous);
});
