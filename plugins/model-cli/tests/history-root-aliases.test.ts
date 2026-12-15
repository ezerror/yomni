import { afterEach, beforeEach, expect, it } from "vitest";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { scanSessionHistory } from "../src/session-history";
import { SessionHistory } from "../src/session-history-service";

let home: string;
let profile: string;
const links: string[] = [];
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "cli-aliases-"));
  profile = join(home, "active");
  await mkdir(profile);
});
afterEach(async () => {
  for (const link of links.splice(0)) await unlink(link);
  await rm(home, { recursive: true, force: true, maxRetries: 4 });
});
async function alias(target: string, path: string) {
  await symlink(
    target,
    path,
    process.platform === "win32" ? "junction" : "dir",
  );
  links.push(path);
}
const signal = new AbortController().signal;
const context = () => ({
  signal,
  workspacePath: home,
  projectId: "p",
  workspaces: [{ projectId: "p", path: home, projectName: "test" }],
  chatSources: [{ agent: "claude", root: profile }],
});
async function transcript(projects: string, text: string) {
  const path = join(projects, "project", "shared.jsonl");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({
      type: "user",
      sessionId: "shared",
      timestamp: "2026-05-01T10:00:00Z",
      cwd: home,
      message: { role: "user", content: text },
    }) + "\n",
  );
}
function history() {
  return new SessionHistory((signal, _home, _env, agents, cache, preview) =>
    scanSessionHistory(
      signal,
      home,
      { CLAUDE_CONFIG_DIR: profile },
      agents,
      cache,
      preview,
    ),
  );
}
it("scans shared Claude projects once and keeps the active account for both destinations", async () => {
  const shared = join(home, ".claude", "projects");
  await transcript(shared, "find this");
  await alias(shared, join(profile, "projects"));
  const seen: string[] = [];
  const result = await scanSessionHistory(
    signal,
    home,
    { CLAUDE_CONFIG_DIR: profile },
    new Set(["claude"]),
    undefined,
    (rows) => seen.push(...rows.map((r) => r.path)),
  );
  expect(seen).toEqual([join(profile, "projects", "project", "shared.jsonl")]);
  expect(result.records).toHaveLength(1);
  const h = history();
  try {
    const page = await h.query({ agents: ["claude"], text: "find" }, context());
    const key = page.entries[0]!.key;
    expect(page.total).toBe(1);
    expect((await h.perform(key, "resume", context())).launch?.env).toEqual({
      CLAUDE_CONFIG_DIR: profile,
    });
    expect(
      (await h.perform(key, "resume-chat", context())).conversation?.id,
    ).toBe("shared");
    expect((await h.perform(key, "reveal-log", context())).reveal).toBe(
      join(shared, "project", "shared.jsonl"),
    );
  } finally {
    h.close();
  }
});

it("retires the previous spelling in indexed text when two homes begin sharing projects", async () => {
  const shared = join(home, ".claude", "projects");
  await transcript(shared, "searchable");
  const h = history();
  try {
    const query = { agents: ["claude"], text: "searchable" };
    const old = (await h.query(query, context())).entries[0]!;
    await alias(shared, join(profile, "projects"));
    const current = await h.query(query, context(), true);
    expect(current.total).toBe(1);
    expect(current.entries[0]!.key).not.toBe(old.key);
    await expect(h.perform(old.key, "copy-path", context())).rejects.toThrow(
      /indexed/,
    );
  } finally {
    h.close();
  }
});

it("does not confuse matching Claude IDs from unrelated physical roots", async () => {
  await transcript(join(home, ".claude", "projects"), "first");
  await transcript(join(profile, "projects"), "second");
  const result = await scanSessionHistory(
    signal,
    home,
    { CLAUDE_CONFIG_DIR: profile },
    new Set(["claude"]),
  );
  expect(result.records.map((r) => r.entry.preview).sort()).toEqual([
    "first",
    "second",
  ]);
});

it("refuses a changed projects junction before refreshing the old conversation into a new target", async () => {
  const link = join(profile, "projects");
  await transcript(join(home, "old"), "first");
  await transcript(join(home, "new"), "second");
  await alias(join(home, "old"), link);
  const h = history();
  try {
    const key = (await h.query({ agents: ["claude"] }, context())).entries[0]!
      .key;
    await unlink(links.pop()!);
    await alias(join(home, "new"), link);
    await expect(h.perform(key, "resume-chat", context())).rejects.toThrow(
      /changed/i,
    );
    expect(
      (await h.query({ agents: ["claude"], text: "second" }, context(), true))
        .total,
    ).toBe(1);
  } finally {
    h.close();
  }
});

it.each([
  ["copilot", "COPILOT_HOME", ".copilot", "session-state", "events.jsonl"],
  ["pi", "PI_CODING_AGENT_DIR", ".pi/agent", "sessions", "example.jsonl"],
  ["codex", "CODEX_HOME", ".codex", "sessions", "rollout-a.jsonl"],
])(
  "deduplicates shared %s directories before publishing any preview",
  async (agent, env, fallback, kind, file) => {
    const parent = join(home, fallback!, kind!);
    await mkdir(parent, { recursive: true });
    await alias(parent, join(profile, kind!));
    const rows =
      agent === "copilot"
        ? [
            {
              type: "session.start",
              data: { sessionId: "same", context: { cwd: home } },
            },
            { type: "user.message", data: { content: "test" } },
          ]
        : agent === "codex"
          ? [
              { type: "session_meta", payload: { id: "same", cwd: home } },
              {
                type: "event_msg",
                payload: { type: "user_message", message: "test" },
              },
            ]
          : [
              { type: "session", id: "same", cwd: home },
              { type: "message", message: { role: "user", content: "test" } },
            ];
    await writeFile(
      join(parent, file!),
      rows.map((r) => JSON.stringify(r)).join("\n"),
    );
    const seen: string[] = [];
    const result = await scanSessionHistory(
      signal,
      home,
      { [env!]: profile },
      new Set([agent!]),
      undefined,
      (batch) => seen.push(...batch.map((r) => r.root)),
    );
    expect(seen).toEqual([profile]);
    expect(result.records).toHaveLength(1);
  },
);
