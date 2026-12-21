import { expect, test, vi } from "vitest";
import { createScopedReadCache } from "../../../packages/plugin-sdk/src/scoped-read-cache";

const project = { level: "project", project: "A", workspace: "/repo" } as const;
function store() {
  return createScopedReadCache<string>({
    maxEntries: 2, maxBytes: 6, ttlMs: 100, size: value => value.length,
  });
}

test("shares concurrent reads without letting a late generation replace an invalidated one", async () => {
  const cache = store();
  let finish!: (s: string) => void;
  const load = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const first = cache.read(project, "git", "1", load);
  expect(cache.read(project, "git", "1", load)).toBe(first);
  cache.invalidate(project, "git");
  await cache.read(project, "git", "1", async () => "new");
  finish("old");
  expect(await first).toBe("old");
  expect(await cache.read(project, "git", "1", load)).toBe("new");
  expect(load).toHaveBeenCalledTimes(1);
  expect(cache.stats()).toMatchObject({ bytes: 3, entries: 1, joins: 1, hits: 1 });
  expect(await cache.read(project, "git", "2", async () => "next")).toBe("next");
  cache.clear();
  expect(cache.stats()).toMatchObject({ entries: 0, bytes: 0 });
});

test("separates worktrees, projects and accounts and bounds retained values by LRU and bytes", async () => {
  const cache = store();
  const read = (scope: Parameters<typeof cache.read>[0], value: string) =>
    cache.read(scope, "name", "1", async () => value);
  const other = { ...project, workspace: "/linked" };
  await read(project, "a");
  expect(await read(other, "b")).toBe("b");
  expect(await read(project, "c")).toBe("a");
  expect(await read({ ...project, project: "B" }, "d")).toBe("d");
  expect(await read(other, "e")).toBe("e");
  expect(await read({ level: "account", account: "A" }, "123456")).toBe("123456");
  expect(cache.stats()).toMatchObject({ entries: 1, bytes: 6 });
  expect(await read({ level: "account", account: "B" }, "1234567")).toBe("1234567");
  expect(cache.stats()).toMatchObject({ entries: 1, bytes: 6 });
});

test("failures are retried and stale reads expire", async () => {
  const cache = store();
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    await expect(cache.read(project, "fs", "", async () => { throw Error("denied"); })).rejects.toThrow("denied");
    await cache.read(project, "fs", "", async () => "old");
    clock.mockReturnValue(100);
    expect(await cache.read(project, "fs", "", async () => "fresh")).toBe("fresh");
  } finally {
    clock.mockRestore();
  }
});

test("invalid limits cannot silently turn off eviction", () => {
  expect(() => createScopedReadCache({ maxEntries: NaN, maxBytes: 256, ttlMs: 1, size: () => 1 })).toThrow(RangeError);
});
