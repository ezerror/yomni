import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HookStore, type HookRule } from "../src/store";
import { HookHistory } from "../src/history";

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(
    cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
const rule = (id: string): HookRule => ({
  id,
  name: id,
  event: "beforePrompt",
  command: "exit 0",
  enabled: true,
  timeoutMs: 1000,
});

it("inherits global rules into projects and rejects stale writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-hook-store-"));
  cleanup.push(root);
  const store = new HookStore(join(root, "hooks.json"));
  const signal = new AbortController().signal;
  await store.save(0, [rule("global")], signal);
  await store.save(1, [rule("local")], signal, "project");
  expect((await store.effective("project")).map((entry) => entry.id)).toEqual([
    "global",
    "local",
  ]);
  expect((await store.effective("other")).map((entry) => entry.id)).toEqual([
    "global",
  ]);
  await expect(store.save(1, [], signal, "project")).rejects.toThrow(
    "其他窗口",
  );
  expect((await store.read("project")).revision).toBe(2);
});

it("keeps recent execution metadata within the selected project", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-hook-history-"));
  cleanup.push(root);
  const history = new HookHistory(join(root, "history.json"));
  const base = {
    at: new Date(0).toISOString(),
    event: "beforePrompt" as const,
    name: "check",
    outcome: "passed" as const,
    exitCode: 0,
    durationMs: 3,
  };
  await history.append({ ...base, projectId: "one" });
  await history.append({ ...base, projectId: "two" });
  expect(await history.read("one")).toEqual([{ ...base, projectId: "one" }]);
  expect(await history.read("two")).toEqual([{ ...base, projectId: "two" }]);
});
