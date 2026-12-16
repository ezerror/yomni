import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { codexHandoffRollout } from "../src/codex-rollout";
import { scanSessionHistory } from "../src/session-history";
import { sessionResume } from "../src/session-history-resume";
import { readCodexTranscript } from "../src/protocols/codex-history-items";

vi.mock("node:fs/promises", { spy: true });

const root = "C:\\Users\\Example\\.codex";
const tail = "sessions\\2026\\07\\20\\rollout-a.jsonl";
let fixture: string | undefined;
afterEach(async () => {
  vi.mocked(lstat).mockReset();
  vi.mocked(realpath).mockReset();
  vi.mocked(readdir).mockReset();
  if (fixture) await rm(fixture, { recursive: true, force: true, maxRetries: 4 });
  fixture = undefined;
});

it.each([
  "\\\\?\\D:\\Users\\Example\\.codex\\" + tail,
  "\\\\?\\GLOBALROOT\\Device\\Volume\\" + tail,
  "\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\" + tail,
  "\\\\.\\" + root + "\\" + tail,
  "\\\\?\\" + root + "\\" + tail.replace("a.jsonl", "a:stream.jsonl"),
  "\\\\?\\" + root + "\\" + tail.replace("rollout", "..\\rollout"),
])("ignores a foreign or indeterminate Windows rollout before reading it: %s", async (file) => {
  await expect(codexHandoffRollout(file, [root])).rejects.toThrow(/original Codex/);
  expect(lstat).not.toHaveBeenCalled();
  expect(realpath).not.toHaveBeenCalled();
  expect(readdir).not.toHaveBeenCalled();
});

it.each([
  "/tmp/sessions/2026/07/20/rollout-a.jsonl",
  "/users/test/.codex/sessions/index.jsonl",
  "/users/test/.codex/sessions/2026/07/20/rollout-x/../../../../outside.jsonl",
  "/users/test/.codex2/sessions/2026/07/20/rollout-b.jsonl",
  "/users/test/.codex/sessions/2026/07/20/../20/rollout-b.jsonl",
  "/users/test/.codex/archives/rollout-a.jsonl",
  "/users/test/.codex/sessions/2026/07/20/rollout-a.jsonl.bak",
  "sessions/2026/07/20/rollout-a.jsonl",
])("rejects a path outside the active rollout layout before probing: %s", async (file) => {
  await expect(codexHandoffRollout(file, ["/users/test/.codex"])).rejects.toThrow(/original Codex/);
  expect(lstat).not.toHaveBeenCalled();
  expect(realpath).not.toHaveBeenCalled();
  expect(readdir).not.toHaveBeenCalled();
});

it.each([
  "\\\\?\\c:\\USERS\\Example\\.codex\\" + tail,
  root + "/sessions/2026/07/20/rollout-a.jsonl",
  "D:\\canonical\\" + tail,
  root + "\\archived_sessions\\rollout-a.jsonl",
])("preserves the active spelling for file access: %s", async (file) => {
  vi.mocked(lstat).mockResolvedValueOnce({ isFile: () => true } as Awaited<ReturnType<typeof lstat>>);
  expect(await codexHandoffRollout(file, [root, "D:\\canonical"])).toBe(file);
  expect(lstat).toHaveBeenCalledExactlyOnceWith(file);
});

const id = "019f81b9-19a9-7651-a8d1-352d9420bd11";
const file = "rollout-2026-07-20T12-00-00-" + id + ".jsonl";
const active = (home: string) => join(home, "sessions", "2026", "07", "20", file);
async function create(home: string, text: string, compressed = false) {
  const path = active(home) + (compressed ? ".zst" : "");
  await mkdir(dirname(path), { recursive: true });
  const body = [
    { type: "session_meta", payload: { id, cwd: fixture } },
    { type: "event_msg", payload: { type: "user_message", message: text, turn_id: "turn-a" } },
  ].map(row => JSON.stringify(row)).join("\n") + "\n";
  await writeFile(path, compressed ? zstdCompressSync(Buffer.from(body)) : body);
  return path;
}

it("finds a compressed legacy session and preserves both homes when a second account has that id", async () => {
  fixture = await mkdtemp(join(tmpdir(), "codex homes "));
  const selected = join(fixture, "selected");
  const fallback = join(fixture, ".codex");
  const compressed = await create(fallback, "original", true);
  const signal = new AbortController().signal;
  const list = async () => (await scanSessionHistory(signal, fixture, { CODEX_HOME: selected }, new Set(["codex"]))).records;
  const found = await list();
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ id, path: compressed, root: fallback });
  expect(sessionResume(found[0]!)).toMatchObject({ args: ["resume", id], env: { CODEX_HOME: fallback } });
  const main = await create(selected, "other account");
  const records = await list();
  expect(records).toHaveLength(2);
  for (const [root, path] of [[fallback, compressed], [selected, main]] as const) {
    const record = records.find(entry => entry.path === path)!;
    expect(sessionResume(record)?.env).toEqual({ CODEX_HOME: root });
  }
  expect(new Set(records.map(record => record.entry.key)).size).toBe(2);
});

it("never replaces a missing pinned rollout with a same-id transcript from another home", async () => {
  fixture = await mkdtemp(join(tmpdir(), "codex provenance "));
  const from = join(fixture, "original");
  const other = join(fixture, "another");
  const existing = await create(other, "unrelated");
  vi.mocked(readdir).mockClear();
  vi.mocked(lstat).mockClear();
  expect(await codexHandoffRollout(active(from), [from])).toBeUndefined();
  expect(vi.mocked(lstat).mock.calls.map(([path]) => path)).toEqual([active(from), active(from) + ".zst"]);
  expect(readdir).not.toHaveBeenCalled();
  await expect(codexHandoffRollout(existing, [from])).rejects.toThrow(/original Codex/);
  expect(lstat).toHaveBeenCalledTimes(2);
});

it("follows the exact compressed twin on handoff before preferring the active file", async () => {
  fixture = await mkdtemp(join(tmpdir(), "codex restored "));
  const signal = new AbortController().signal;
  const compressed = await create(fixture, "saved", true);
  expect(await codexHandoffRollout(active(fixture), [fixture])).toBe(compressed);
  const snapshot = await readCodexTranscript(compressed, id, signal);
  expect(snapshot.turns.get("turn-a")?.[0]?.content).toBe("saved");
  const plain = await create(fixture, "live");
  expect(await codexHandoffRollout(compressed, [fixture])).toBe(plain);
  const resumed = await readCodexTranscript(plain, id, signal);
  expect(resumed.turns.get("turn-a")?.[0]?.content).toBe("live");
});
