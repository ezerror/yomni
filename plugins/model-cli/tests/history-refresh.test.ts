import { mkdtemp, mkdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

let home: string, file: string, history: SessionHistory;
let beforeCommit: () => Promise<void>;
const context = { signal: new AbortController().signal };
const agents = ["codex"];
const page = (text = "") => history.page({ agents, text }, context);
const refresh = (signal = context.signal) => history.refresh({ signal }, agents, true);
const json = (id: string, word: string) => [
  { type: "session_meta", payload: { id, cwd: home } },
  { type: "event_msg", payload: { type: "user_message", message: word } },
].map(item => JSON.stringify(item)).join("\n") + "\n";

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "yomni-refresh-"));
  file = join(home, ".codex", "sessions", "2026", "12", "16", "rollout-example.jsonl");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, json("main", "firstgeneration"));
  beforeCommit = async () => {};
  history = new SessionHistory(async (signal, _home, _env, selected, cache, publish) => {
    const result = await scanSessionHistory(signal, home, {}, selected, cache, publish);
    await beforeCommit();
    return result;
  });
});
afterEach(async () => {
  history.close();
  await rm(home, { recursive: true, force: true });
});

it("keeps searches and details on the committed generation until every replacement is ready", async () => {
  await refresh();
  const key = page().entries[0]!.key;
  await writeFile(file, json("main", "secondgeneration"));
  await writeFile(join(dirname(file), "rollout-new.jsonl"), json("new", "anothernew"));
  beforeCommit = async () => {
    expect(page("firstgeneration").total).toBe(1);
    expect(page("secondgeneration").total).toBe(0);
    expect(page().total).toBe(1);
    expect(history.details(key).firstPrompt).toBe("firstgeneration");
  };
  await refresh();
  expect(page("firstgeneration").total).toBe(0);
  expect(page("secondgeneration").total).toBe(1);
  expect(page().total).toBe(2);
  expect(history.details(key).firstPrompt).toBe("secondgeneration");
});

it.each(["abort", "throw"])("discards a first preview after %s and lets a fresh search find the retry", async reason => {
  const controller = new AbortController();
  beforeCommit = async () => {
    expect(page("firstgeneration").total).toBe(1);
    if (reason === "abort") controller.abort(new Error("cancelled"));
    else throw new Error("cancelled");
  };
  await expect(refresh(controller.signal)).rejects.toThrow("cancelled");
  expect(page().total).toBe(0);
  beforeCommit = async () => {};
  await refresh();
  expect(page("firstgeneration").total).toBe(1);
});

it.each(["abort", "throw"])("retries a changed file after %s without leaving an invisible match", async reason => {
  await refresh();
  await writeFile(file, json("main", "secondgeneration"));
  const controller = new AbortController();
  beforeCommit = async () => {
    if (reason === "abort") controller.abort(new Error("cancelled"));
    else throw new Error("cancelled");
  };
  await expect(refresh(controller.signal)).rejects.toThrow("cancelled");
  beforeCommit = async () => {};
  await refresh();
  expect(page("secondgeneration").total).toBe(1);
  expect(page("firstgeneration").total).toBe(0);
});

it.each(["remove", "replace"])("does not commit a stale first read after %s", async change => {
  beforeCommit = async () => {
    if (change === "remove") await unlink(file);
    else {
      await writeFile(file + ".replacement", json("other", "liveneedle"));
      await rename(file + ".replacement", file);
    }
  };
  await refresh();
  expect(page().total).toBe(0);
  expect(page("firstgeneration").total).toBe(0);
  beforeCommit = async () => {};
  if (change === "remove") await writeFile(file, json("other", "liveneedle"));
  await refresh();
  expect(page("liveneedle").total).toBe(1);
  expect(page("firstgeneration").total).toBe(0);
});

it("does not hand a purged thread's search rows to a new thread using the same filename", async () => {
  await refresh();
  const key = page().entries[0]!.key;
  await unlink(file);
  await refresh();
  await writeFile(file, json("other", "liveneedle"));
  await refresh();
  expect(page("firstgeneration").total).toBe(0);
  expect(page("liveneedle").total).toBe(1);
  expect(page().entries[0]?.key).not.toBe(key);
  expect(() => history.details(key)).toThrow();
});

it("ignores late preview callbacks after the originating scan has failed", async () => {
  const { records } = await scanSessionHistory(context.signal, home, {}, new Set(agents));
  let late!: () => void;
  history.close();
  history = new SessionHistory(async (_s, _h, _e, _a, _c, publish) => {
    late = () => publish!(records);
    throw new Error("scan failed");
  });
  await expect(refresh()).rejects.toThrow("scan failed");
  late();
  expect(page().total).toBe(0);
});

it("does not hand off a provisional transcript removed before the first scan commits", async () => {
  const ready = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  beforeCommit = async () => {
    ready.resolve();
    await release.promise;
  };
  const pending = refresh();
  await ready.promise;
  const key = page().entries[0]!.key;
  const attempt = history.perform(key, "copy-path", context).then(result => result.text, () => "retired");
  try {
    await unlink(file);
  } finally {
    release.resolve();
  }
  await pending;
  expect(await attempt).toBe("retired");
});
