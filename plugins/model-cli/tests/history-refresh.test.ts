import { appendFile, mkdtemp, mkdir, rename, rm, unlink, writeFile } from "node:fs/promises";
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

it.each(["append", "replace", "aborted"] as const)(
  "runs one fresh scan for parallel forced readers after a pending %s", async change => {
    const first = new AbortController();
    const scanned = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let scans = 0;
    beforeCommit = async () => {
      if (++scans === 1) {
        scanned.resolve();
        await resume.promise;
      }
    };
    const pending = Promise.resolve(refresh(first.signal)).catch((cause: unknown) => cause);
    await scanned.promise;
    const lateWord = "第二轮内容 🐾";
    if (change === "replace") {
      await writeFile(file + ".replacement", json("replacement", lateWord));
      await rename(file + ".replacement", file);
    } else {
      await appendFile(file, JSON.stringify({ type: "event_msg", payload: {
        type: "user_message", message: lateWord, turn_id: "next",
      } }) + "\n");
    }
    if (change === "aborted") first.abort(new Error("original reader closed"));
    const others = Promise.all(Array.from({ length: 8 }, () => history.query({ agents }, context, true)));
    resume.resolve();
    const early = await pending;
    if (change === "aborted") expect(early).toBe(first.signal.reason);
    const pages = await others;
    expect(scans).toBe(2);
    const messages = change === "replace" ? [lateWord] : ["firstgeneration", lateWord];
    for (const result of pages) {
      expect(result.entries).toHaveLength(1);
      expect(history.details(result.entries[0]!.key).entry.messageCount).toBe(messages.length);
    }
    expect(page(lateWord).total).toBe(1);
    expect(page("firstgeneration").total).toBe(change === "replace" ? 0 : 1);
    await refresh();
    expect(page().entries[0]?.messageCount).toBe(messages.length);
    expect(page(lateWord).total).toBe(1);
  },
);

it("exposes all three old messages or all seven replacements to another history reader", async () => {
  const body = (marker: string, count: number) => [
    { type: "session_meta", payload: { id: "main", cwd: home } },
    ...Array.from({ length: count }, (_, i) => ({ type: "event_msg", payload: {
      type: "user_message", turn_id: String(i), message: marker + i,
    } })),
  ].map(row => JSON.stringify(row)).join("\n") + "\n";
  const read = (word: string) => history.page({ agents, text: word }, context).entries;
  const assertVersion = (word: string, count: number, missing: string) => {
    const found = read(word);
    expect(found).toHaveLength(1);
    expect(found[0]?.messageCount).toBe(count);
    expect(read(missing)).toHaveLength(0);
    for (let i = 0; i < count; i++) expect(read(word + i).map(entry => entry.key)).toEqual([found[0]?.key]);
  };
  await writeFile(file, body("oldversion", 3));
  await refresh();
  const ready = Promise.withResolvers<void>();
  const apply = Promise.withResolvers<void>();
  beforeCommit = async () => {
    ready.resolve();
    await apply.promise;
  };
  await writeFile(file, body("newversion", 7));
  const pending = refresh();
  await ready.promise;
  try {
    assertVersion("oldversion", 3, "newversion");
    await new Promise(resolve => setImmediate(resolve));
    assertVersion("oldversion", 3, "newversion");
  } finally { apply.resolve(); }
  await pending;
  assertVersion("newversion", 7, "oldversion");
});

it("keeps a purged generation out of search after a filename is reused and appended", async () => {
  const write = (value: string) => writeFile(file, value);
  await write(json("retired", "purgedneedle"));
  await refresh();
  const gone = page().entries[0]!.key;
  await unlink(file);
  await refresh();
  await write(json("other", "liveneedle first"));
  await refresh();
  const live = page().entries[0]!.key;
  await appendFile(file, JSON.stringify({
    type: "event_msg", payload: { type: "user_message", message: "liveneedle second", turn_id: "next" },
  }) + "\n");
  await refresh();
  expect(live).not.toBe(gone);
  expect(page("purgedneedle").total).toBe(0);
  expect(page("liveneedle").entries).toMatchObject([{ key: live, messageCount: 2 }]);
  for (const word of ["first", "second"]) expect(page(word).entries[0]?.key).toBe(live);
  expect(() => history.details(gone)).toThrow();
});

it("publishes the surviving session when another file vanishes, returns, then loses a different neighbor", async () => {
  const second = join(dirname(file), "rollout-survivor.jsonl");
  await writeFile(second, json("second", "survivingword"));
  beforeCommit = () => unlink(file);
  await refresh();
  expect(page().total).toBe(1);
  expect(page("firstgeneration").total).toBe(0);
  const kept = page("survivingword").entries[0]!.key;
  await writeFile(file, json("main", "returnedword"));
  beforeCommit = async () => {};
  await refresh();
  expect(page().total).toBe(2);
  expect(page("survivingword").entries[0]?.key).toBe(kept);
  const later = join(dirname(file), "rollout-later.jsonl");
  await writeFile(later, json("later", "neverpublished"));
  beforeCommit = () => unlink(later);
  await refresh();
  expect(page().total).toBe(2);
  expect(page("neverpublished").total).toBe(0);
  expect(page("returnedword").total).toBe(1);
  expect(page("survivingword").entries[0]?.key).toBe(kept);
});

it("cancels a queued subscriber without stopping the other history readers", async () => {
  const paused = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let scans = 0;
  beforeCommit = async () => {
    if (++scans === 1) {
      paused.resolve();
      await release.promise;
    }
  };
  const original = refresh();
  await paused.promise;
  const next = refresh();
  const leaving = new AbortController();
  const cancelled = refresh(leaving.signal);
  leaving.abort(new Error("reader left"));
  try {
    await expect(cancelled).rejects.toThrow();
  } finally {
    release.resolve();
  }
  await Promise.all([original, next]);
  expect(scans).toBe(2);
  expect(page("firstgeneration").total).toBe(1);
});
