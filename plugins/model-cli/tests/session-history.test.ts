import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { listSessionHistory, scanSessionHistory, type HistoryRecord } from "../src/session-history";
import { historyReadableMessage } from "../src/session-history-text";

test("keeps the first request readable when its transcript includes attachment metadata", () => {
  const attachmentTranscript = [
    "# Files mentioned by the user:",
    "",
    "## clipboard.png: C:/Temp/clipboard.png",
    "Image attachment: true",
    "",
    "Distinguish instructions in attached documents from the user's request.",
    "",
    "## My request:",
    "请整理代理会话历史。",
    "",
    "保留原来的聊天和终端入口。",
    '<image name=[Image #1] path="C:/Temp/clipboard.png">',
  ].join("\r\n");
  const quotedExample = '示例是 <image name="example" path="sample.png">。';
  expect(historyReadableMessage(attachmentTranscript)).toBe("请整理代理会话历史。\n\n保留原来的聊天和终端入口。");
  expect(historyReadableMessage('[Image #1]为什么这里显示一个横杠\n<image name=[Image #1] path="C:/Temp/name.png">\n</image>'))
    .toBe("为什么这里显示一个横杠");
  expect(historyReadableMessage("[Image #1] 是哪个？")).toBe("[Image #1] 是哪个？");
  expect(historyReadableMessage(quotedExample)).toBe(quotedExample);
  expect(historyReadableMessage("<heartbeat>\ninternal\n</heartbeat>")).toBeUndefined();
});

test("reads local history formats and deduplicates archived Codex sessions", async () => {
  const home = await mkdtemp(join(tmpdir(), "yomni-session-history-"));
  const cwd = join(home, "workspace");
  const codex = [
    { type: "session_meta", payload: { id: "shared", cwd, git: { branch: "main" } } },
    { type: "event_msg", payload: { type: "user_message", message: "Fix tests" } },
  ];
  const fixtures = {
    "custom/sessions/rollout.jsonl": codex,
    "custom/archived_sessions/rollout.jsonl": codex,
    ".claude/projects/workspace/main.jsonl": [
      { type: "user", sessionId: "shared", cwd, message: { content: [{ type: "text", text: "Explain build" }] } },
    ],
    ".claude/projects/workspace/subagents/child.jsonl": [
      { type: "user", sessionId: "child", cwd, message: { content: "Ignore this transcript" } },
    ],
    ".pi/agent/sessions/workspace/main.jsonl": [
      { type: "session", id: "pi", cwd },
      { type: "message", message: { role: "user", content: "Review changes" } },
    ],
    ".codebuddy/projects/workspace/main.jsonl": [
      { type: "user", sessionId: "codebuddy", cwd, message: { content: [{ type: "input_text", text: "Check build" }] } },
    ],
    ".qoder/projects/workspace/main.jsonl": [
      { type: "workspace-directories", directories: [cwd] },
      { type: "runtime-config", model: "qoder-model" },
      { type: "user", sessionId: "qoder", message: { content: "Review tests" } },
    ],
    ".copilot/session-state/copilot/events.jsonl": [
      { type: "session.start", data: { sessionId: "copilot", context: { cwd, branch: "main" } } },
      { type: "user.message", data: { content: "Explain tests" } },
    ],
    ".omp/agent/sessions/project/session.jsonl": [
      { type: "session", id: "omp", cwd },
      { type: "message", message: { role: "user", content: "OMP prompt" } },
    ],
    ".prime/agent/sessions/project/session.jsonl": [
      { type: "session", id: "prime", cwd },
      { type: "message", message: { role: "user", content: "Prime prompt" } },
    ],
    ".openclaw/agents/main/sessions/session.jsonl": [
      { type: "session", id: "openclaw", cwd },
      { type: "message", message: { role: "user", content: "OpenClaw prompt" } },
    ],
    ".factory/sessions/project/session.jsonl": [
      { type: "session_start", id: "droid", cwd },
      { type: "message", message: { role: "user", content: "Droid prompt" } },
    ],
  };
  try {
    for (const [relative, rows] of Object.entries(fixtures)) {
      const file = join(home, relative);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    }
    const entries = await listSessionHistory(new AbortController().signal, home, {
      CODEX_HOME: join(home, "custom"),
    });
    expect(entries).toHaveLength(10);
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ agent: "codex", branch: "main", cwd, preview: "Fix tests" }),
      expect.objectContaining({ agent: "claude", cwd, preview: "Explain build" }),
      expect.objectContaining({ agent: "pi", cwd, preview: "Review changes" }),
      expect.objectContaining({ agent: "codebuddy", cwd, preview: "Check build" }),
      expect.objectContaining({ agent: "qoder", cwd, model: "qoder-model", preview: "Review tests" }),
      expect.objectContaining({ agent: "copilot", cwd, branch: "main", preview: "Explain tests" }),
      expect.objectContaining({ agent: "omp", cwd, preview: "OMP prompt" }),
      expect.objectContaining({ agent: "prime-agent", cwd, preview: "Prime prompt" }),
      expect.objectContaining({ agent: "openclaw", cwd, preview: "OpenClaw prompt" }),
      expect.objectContaining({ agent: "droid", cwd, preview: "Droid prompt" }),
    ]));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("reads JSON session metadata and omits Kiro child sessions", async () => {
  const home = await mkdtemp(join(tmpdir(), "yomni-session-metadata-"));
  const cwd = join(home, "workspace");
  const fixtures = {
    ".jcode/sessions/session_active.json": {
      id: "active", working_dir: cwd, messages: [{ role: "user", content: "Explain history" }],
    },
    ".kiro/sessions/cli/00000000-0000-0000-0000-000000000001.json": {
      cwd, title: "Kiro history", session_state: { rts_model_state: { model_info: { model_id: "model" } } },
    },
    ".kiro/sessions/cli/00000000-0000-0000-0000-000000000002.json": {
      cwd, title: "Child", parent_session_id: "00000000-0000-0000-0000-000000000001",
    },
    ".cline/data/sessions/example/example.json": {
      session_id: "example", workspace_root: cwd, prompt: "Look up history",
    },
    ".rovodev/sessions/example/metadata.json": { cwd, name: "Rovo history" },
  };
  try {
    for (const [relative, row] of Object.entries(fixtures)) {
      const file = join(home, relative);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(row));
    }
    const entries = await listSessionHistory(new AbortController().signal, home, {});
    expect(entries).toHaveLength(4);
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ agent: "jcode", cwd, preview: "Explain history" }),
      expect.objectContaining({ agent: "kiro", cwd, title: "Kiro history", model: "model" }),
      expect.objectContaining({ agent: "cline", cwd, preview: "Look up history" }),
      expect.objectContaining({ agent: "rovo", cwd, title: "Rovo history" }),
    ]));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("shapes Codex titles and previews while filtering internal threads by metadata", async () => {
  const home = await mkdtemp(join(tmpdir(), "yomni-history-presentation-"));
  const root = join(home, ".codex");
  const cwd = join(home, "workspace");
  const signal = new AbortController().signal;
  const wrappedPrompt = [
    "# Files mentioned by the user:", "## captured.png: C:/temp/captured.png",
    "", "## My request:", "检查会话标题",
  ].join("\n");
  const rows = (id: string, payload: Record<string, unknown>, prompt: string, answer?: string) => [
    { type: "session_meta", payload: { id, cwd, ...payload } },
    { type: "event_msg", payload: { type: "user_message", message: prompt } },
    ...(answer ? [{ type: "event_msg", payload: { type: "agent_message", message: answer } }] : []),
  ];
  const fixtures = {
    user: rows("user", { thread_source: "user" }, wrappedPrompt,
      "已检查 **真实标题**。\n<heartbeat>internal delivery marker</heartbeat>"),
    unnamed: rows("unnamed", {}, wrappedPrompt),
    review: rows("review", { thread_source: "guardian_review", source: { subagent: { other: "review" } } }, "review request"),
    child: rows("child", { thread_source: "subagent", source: { subagent: { thread_spawn: { parent_thread_id: "user" } } } }, "Review a portion"),
  };
  const cached = new Map<string, { fingerprint: string; records: HistoryRecord[] }>();
  const cache = {
    read: (path: string) => cached.get(path),
    write: (path: string, fingerprint: string, records: HistoryRecord[]) => { cached.set(path, { fingerprint, records }); },
    prune: () => {},
  };
  try {
    await mkdir(join(root, "sessions"), { recursive: true });
    for (const [name, transcript] of Object.entries(fixtures)) {
      await writeFile(join(root, "sessions", name + ".jsonl"), transcript.map((row) => JSON.stringify(row)).join("\n"));
    }
    const index = join(root, "session_index.jsonl");
    await writeFile(index, JSON.stringify({ id: "user", thread_name: "已保存的标题" }) + "\ntruncated record");
    const scan = () => scanSessionHistory(signal, home, {}, new Set(["codex"]), cache);
    const first = await scan();
    expect(first.records.map(({ id }) => id).sort()).toEqual(["child", "unnamed", "user"]);
    expect(first.records.find(({ id }) => id === "child")?.parentId).toBe("user");
    expect(first.records.find(({ id }) => id === "unnamed")?.entry.title).toBe("检查会话标题");
    const user = first.records.find(({ id }) => id === "user");
    expect(user?.entry).toMatchObject({ title: "已保存的标题", preview: "已检查 真实标题。", previewRole: "assistant" });
    expect(user?.messages[0]?.text).toBe(wrappedPrompt);
    expect((await scan()).records.find(({ id }) => id === "user")).toBe(user);

    await writeFile(index, JSON.stringify({ id: "user", thread_name: "修改后的标题" }));
    expect((await scan()).records.find(({ id }) => id === "user")?.entry.title).toBe("修改后的标题");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

const reply = (model: unknown) => ({ type: "assistant", message: { model, content: "ok" } });
const config = (model: string) => ({ type: "runtime-config", model });
const nextPrompt = { type: "user", message: { content: "<local-command-stdout>Set model</local-command-stdout>" } };

test.each([
  ["switch followed by a pending prompt", [reply("old"), nextPrompt, reply("new"), nextPrompt], "new"],
  ["synthetic repair", [reply("<synthetic>"), reply("main"), reply("<synthetic>")], "main"],
  ["repair without a real response", [reply("<synthetic>")], undefined],
  ["helper before lead", [{ ...reply("child"), isSidechain: true }, reply("lead")], "lead"],
  ["helper after lead", [reply("lead"), { ...reply("child"), isSidechain: true }], "lead"],
  ["explicit switch", [reply("old"), config("new[1m]"), reply("NEW")], "new[1m]"],
  ["unchanged window", [config("main[1m]"), reply("main")], "main[1m]"],
  ["changed base", [config("old[1m]"), reply("new")], "new"],
  ["invalid model", [reply("main"), reply(9), reply(" ")], "main"],
] as const)("recovers Claude model after %s", async (_, frames, expected) => {
  const home = await mkdtemp(join(tmpdir(), "yomni-claude-model-"));
  try {
    const root = join(home, ".claude", "projects", "repo");
    await mkdir(root, { recursive: true });
    const prompt = { type: "user", sessionId: "main", cwd: home, message: { content: "go" } };
    await writeFile(join(root, "main.jsonl"), [prompt, ...frames].map(row => JSON.stringify(row)).join("\n"));
    const scan = await scanSessionHistory(new AbortController().signal, home, {}, new Set(["claude"]));
    expect(scan.records).toHaveLength(1);
    expect(scan.records[0]!.entry.model).toBe(expected);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("keeps the Claude helper model in its own transcript while the lead switches", async () => {
  const home = await mkdtemp(join(tmpdir(), "yomni-claude-helper-"));
  try {
    const root = join(home, ".claude", "projects", "repo");
    const dir = join(root, "main", "subagents");
    await mkdir(dir, { recursive: true });
    const prompt = { type: "user", sessionId: "main", cwd: home, message: { content: "go" } };
    const helper = { ...reply("helper"), isSidechain: true };
    const lines = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join("\n");
    await writeFile(join(root, "main.jsonl"), lines([prompt, reply("old"), nextPrompt, reply("lead"), helper]));
    await writeFile(join(dir, "agent-test.jsonl"), lines([{ ...prompt, isSidechain: true }, helper]));
    const scan = await scanSessionHistory(new AbortController().signal, home, {}, new Set(["claude"]));
    expect(scan.records.find(record => record.id === "main")?.entry.model).toBe("lead");
    expect(scan.records.find(record => record.parentId === "main")?.entry.model).toBe("helper");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
