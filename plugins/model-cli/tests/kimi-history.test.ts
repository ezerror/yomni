import { afterEach, beforeEach, expect, it } from "vitest";
import {
  appendFile,
  mkdir,
  mkdtemp,
  rm,
  writeFile,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

let home: string, base: string, index: string, history: SessionHistory;
const signal = new AbortController().signal;
const context = () => ({
  signal,
  projectId: "project",
  workspacePath: home,
  workspaces: [{ path: home, projectId: "project", projectName: "test" }],
  chatSources: [{ agent: "kimi", root: base }],
});
const line = (x: object) => JSON.stringify(x) + "\n";
const user = (text: string, kind = "user") =>
  line({
    type: "context.append_message",
    message: {
      role: "user",
      origin: { kind },
      content: [{ type: "text", text }],
    },
  });
const part = (text: string) =>
  line({
    type: "context.append_loop_event",
    event: { type: "content.part", part: { type: "text", text } },
  });
const end = line({
  type: "context.append_loop_event",
  event: { type: "step.end" },
});
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "kimi-history-"));
  base = join(home, "account");
  index = join(base, "session_index.jsonl");
  history = new SessionHistory((s, _h, _e, agents, cache, preview) =>
    scanSessionHistory(
      s,
      home,
      { KIMI_CODE_HOME: base },
      agents,
      cache,
      preview,
    ),
  );
});
afterEach(async () => {
  history.close();
  await rm(home, { recursive: true, force: true, maxRetries: 4 });
});
const page = () => history.query({ agents: ["kimi"] }, context(), true);
async function seed(id = "session_001", agent = "main") {
  const folder = join(base, "sessions", "workspace", id);
  const dir = join(folder, "agents", agent);
  const state = join(folder, "state.json");
  const wire = join(dir, "wire.jsonl");
  await mkdir(dir, { recursive: true });
  await writeFile(
    state,
    JSON.stringify({
      createdAt: 1730000000000,
      updatedAt: 1760000000000,
      lastPrompt: "summary",
      agents: {
        child: { type: "main", parentAgentId: "another" },
        [agent]: { type: "main" },
      },
    }),
  );
  await appendFile(
    index,
    line({ sessionId: id, workDir: join(home, "old") }) +
      "broken\n" +
      line({ sessionId: id, workDir: home }),
  );
  return { state, dir, folder, wire };
}
it("identifies each Kimi session directory and reads only its primary agent", async () => {
  for (const name of ["session_alpha", "session_beta"]) {
    const s = await seed(name, "primary");
    await writeFile(
      s.wire,
      user("injected", "reminder") +
        user(name) +
        part("hello ") +
        part("there") +
        end +
        line({ type: "usage.record", model: "kimi-model" }),
    );
    for (const id of ["main", "child"]) {
      const dir = join(s.folder, "agents", id);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "wire.jsonl"), user("unrelated child"));
    }
    await writeFile(
      join(s.folder, "context.jsonl"),
      line({ role: "user", content: "not the wire" }),
    );
  }
  const entries = (await page()).entries;
  expect(entries).toHaveLength(2);
  expect(entries.map((e) => e.title).sort()).toEqual([
    "session_alpha",
    "session_beta",
  ]);
  for (const row of entries) {
    expect(row).toMatchObject({
      model: "kimi-model",
      preview: "hello there",
      cwd: home,
      messageCount: 2,
      createdAt: new Date(1730000000000).toISOString(),
      updatedAt: new Date(1760000000000).toISOString(),
    });
    const action = await history.perform(row.key, "resume", context());
    expect(action.launch).toMatchObject({
      args: ["--session", row.title],
      env: { KIMI_CODE_HOME: base },
    });
    const opened = await history.perform(row.key, "resume-chat", context());
    expect(opened.conversation?.messages.map((m) => m.text)).toEqual([
      row.title,
      "hello there",
    ]);
  }
});
it("lists metadata without a wire, detects its arrival and refreshes an appended reply", async () => {
  const s = await seed();
  const first = (await page()).entries[0]!;
  expect(first).toMatchObject({ title: "summary", messageCount: 0 });
  expect(first.actions).not.toContain("resume-chat");
  await writeFile(s.wire, user("first") + part("partial"));
  expect(
    (await history.perform(first.key, "reveal-log", context())).reveal,
  ).toBe(s.wire);
  await appendFile(s.wire, part(" answer") + end);
  expect(
    (await history.perform(first.key, "resume-chat", context())).conversation
      ?.entry.preview,
  ).toBe("partial answer");
  await unlink(s.wire);
  expect(
    (await history.perform(first.key, "reveal-log", context())).reveal,
  ).toBe(s.state);
});
it("rechecks the latest indexed workspace before continuing with an unchanged wire", async () => {
  const s = await seed();
  await writeFile(s.wire, user("original"));
  const key = (await page()).entries[0]!.key;
  await appendFile(
    index,
    line({ sessionId: "session_001", workDir: join(home, "other") }),
  );
  await expect(
    history.perform(key, "resume-chat", context()),
  ).rejects.toThrow();
  expect(history.details(key).entry.cwd).toBe(join(home, "other"));
  await unlink(index);
  const row = (await page()).entries[0]!;
  expect(row.cwd).toBeUndefined();
  expect(row.actions).not.toContain("resume");
});
it("reselects the primary agent on a state-only change and keeps streams out of one another", async () => {
  const s = await seed();
  await writeFile(s.wire, user("first"));
  const key = (await page()).entries[0]!.key;
  const dir = join(s.folder, "agents", "alternate");
  await mkdir(dir);
  await writeFile(join(dir, "wire.jsonl"), user("replacement") + part("ok"));
  await writeFile(
    s.state,
    JSON.stringify({
      title: "updated",
      agents: { alternate: { type: "main" } },
    }),
  );
  const action = await history.perform(key, "resume-chat", context());
  expect(action.conversation?.messages.map((m) => m.text)).toEqual([
    "replacement",
    "ok",
  ]);
  expect(history.page({ text: "first" }, context()).total).toBe(0);
});
it("does not expose orphan agent streams as separate sessions while state is missing or invalid", async () => {
  const s = await seed("session_orphan", "child");
  await writeFile(s.wire, user("child prompt"));
  await writeFile(s.state, "{");
  expect((await page()).entries).toHaveLength(0);
  await unlink(s.state);
  expect((await page()).entries).toHaveLength(0);
  await writeFile(s.state, JSON.stringify({ agents: { child: { type: "main" } } }));
  expect((await page()).entries[0]?.title).toBe("child prompt");
});
it("preserves legacy stand-alone context files that carry their own native id", async () => {
  const dir = join(base, "sessions", "old");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "context.jsonl"),
    line({
      sessionId: "older",
      cwd: home,
      role: "user",
      content: "legacy prompt",
    }),
  );
  const row = (await page()).entries[0]!;
  expect(
    (await history.perform(row.key, "resume", context())).launch?.args,
  ).toEqual(["--session", "older"]);
});
