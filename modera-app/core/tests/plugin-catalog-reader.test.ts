import { expect, it, vi } from "vitest";
import { createPluginCatalogReader } from "../apps/desktop/src/renderer/src/app/plugin-catalog";

const snapshot = () => ({ plugins: [], errors: [] });

it("exposes resolved metadata synchronously only for the matching live scope", async () => {
  let complete!: (value: ReturnType<typeof snapshot>) => void;
  const reader = createPluginCatalogReader(
    () => new Promise((resolve) => (complete = resolve)),
  );
  const pending = reader.read("a", "s");
  expect(reader.peek("a", "s")).toBeUndefined();
  const value = snapshot();
  complete(value);
  await pending;
  expect(reader.peek("a", "s")).toBe(value);
  expect(reader.peek("b", "s")).toBeUndefined();
  expect(reader.peek("a", "other")).toBeUndefined();
  reader.invalidate(true);
  expect(reader.peek("a", "s")).toBeUndefined();
});

it("shares a loaded snapshot and an in-flight read without repeated IPC", async () => {
  const load = vi.fn(async () => snapshot());
  const reader = createPluginCatalogReader(load);
  const results = await Promise.all(
    Array.from({ length: 12 }, () => reader.read("a", "s")),
  );
  expect(load).toHaveBeenCalledTimes(1);
  expect(results.every((value) => value === results[0])).toBe(true);
  await reader.read("a", "s");
  expect(load).toHaveBeenCalledTimes(1);
  await reader.read("b", "s");
  await reader.read("a", "other");
  await reader.read(null);
  expect(load).toHaveBeenCalledTimes(4);
});

it("discards late plugin results and joins the replacement read", async () => {
  let complete!: (value: ReturnType<typeof snapshot>) => void;
  const load = vi
    .fn()
    .mockImplementationOnce(
      () => new Promise((resolve) => (complete = resolve)),
    )
    .mockResolvedValue(snapshot());
  const reader = createPluginCatalogReader(load);
  const old = reader.read("a", "s");
  reader.invalidate();
  const current = reader.read("a", "s");
  complete(snapshot());
  expect(await old).toBe(await current);
  expect(await reader.read("a", "s")).toBe(await current);
  expect(load).toHaveBeenCalledTimes(2);
});

it("rejects an account's late results instead of reissuing them as another user", async () => {
  let complete!: (value: ReturnType<typeof snapshot>) => void;
  const reader = createPluginCatalogReader(
    () => new Promise((resolve) => (complete = resolve)),
  );
  const old = reader.read("a", "s");
  const rejection = expect(old).rejects.toThrow("account changed");
  reader.invalidate(true);
  complete(snapshot());
  await rejection;
});

it("explicitly rescans and retries failures without retaining rejected promises", async () => {
  const load = vi
    .fn()
    .mockResolvedValueOnce(snapshot())
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(snapshot());
  const reader = createPluginCatalogReader(load);
  await reader.read("a");
  await expect(reader.read("a", undefined, { refresh: true })).rejects.toThrow(
    "offline",
  );
  await reader.read("a");
  expect(load).toHaveBeenCalledTimes(3);
  expect(load.mock.calls[1]).toEqual(["a", undefined, { refresh: true }]);
});

it("bounds retained UI scopes", async () => {
  const load = vi.fn(async () => snapshot());
  const reader = createPluginCatalogReader(load);
  for (let i = 0; i < 65; i++) await reader.read("a", `session-${i}`);
  await reader.read("a", "session-64");
  expect(load).toHaveBeenCalledTimes(65);
  await reader.read("a", "session-0");
  expect(load).toHaveBeenCalledTimes(66);
});
