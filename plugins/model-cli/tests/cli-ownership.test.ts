import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import type { ConnectionAdapter, RuntimePorts } from "../src/adapter";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { harnessTurnInput } from "../src/protocols/session-input";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "cli-owner-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5 }); });

const claimant = (path = root) => new ConnectionService(new ConnectionStore(path), async () => {}, []);
const busy = /active CLI turn|active Codex turn|TERMINAL_BUSY/;

it("keeps a terminal reservation across services and ignores a stale second release", () => {
  const a = claimant();
  const b = claimant();
  const release = a.acquireCodexConversation("chat");
  try {
    expect(() => b.acquireCodexConversation("chat")()).toThrow(busy);
  } finally { release(); }
  const finish = b.acquireCodexConversation("chat");
  try {
    release();
    expect(() => a.acquireCodexConversation("chat")()).toThrow(busy);
  } finally { finish(); }
});

it("does not let an old Codex release drop its successor in the same service", () => {
  const owner = claimant();
  const release = owner.acquireCodexConversation("chat");
  release();
  const next = owner.acquireCodexConversation("chat");
  try {
    release();
    expect(() => owner.acquireCodexConversation("chat")()).toThrow(busy);
  } finally { next(); }
});

it("holds both parent and child Codex threads across profiles until the owning scope closes", () => {
  const first = claimant().codexThreads.open(root);
  const other = claimant().codexThreads.open(root);
  try {
    first.claim("parent");
    first.claim("parent");
    first.claim("child");
    other.claim("independent");
    expect(() => other.claim("child")).toThrow(busy);
    expect(() => other.claim("parent")).toThrow(busy);
    first.close();
    other.claim("child");
    other.claim("parent");
    first.close();
    expect(() => first.claim("parent")).toThrow(/unavailable/);
  } finally { first.close(); other.close(); }
});

async function setup(agent: string) {
  const store = new ConnectionStore(root);
  const { id } = await store.save({ adapterId: agent, authentication: "cli", models: ["m"],
    name: "local", enabled: true, executable: "fixture" });
  const dispatch = vi.fn();
  async function open(runId: string, session = "chat", projectId = "p") {
    const sessionId = session as ModelRequest["sessionId"];
    const adapter = {
      descriptor: { id: agent },
      runtime(_connection: unknown, _input: unknown, ports: RuntimePorts) {
        return { async *run() {
          await ports.load(session);
          dispatch(runId);
          await ports.save(session, { threadId: "native", lastMessageId: "new", pending: true, runId });
          yield { type: "text-delta", text: "working" };
          await ports.save(session, { threadId: "native", lastMessageId: "new", runId });
          yield { type: "completed" };
        } };
      },
    } as unknown as ConnectionAdapter;
    const service = new ConnectionService(new ConnectionStore(root), async () => {}, [adapter]);
    const runtime = await service.runtime(id, { projectId, sessionId, content: "new",
      selection: { model: "m", profileId: id, reasoningEffort: "none" } });
    return runtime.run({ sessionId, runId: runId as ModelRequest["runId"], tools: [],
      signal: AbortSignal.timeout(3500), messages: [{ id:"new", role:"user", content:"go", createdAt:"" }] })[Symbol.asyncIterator]();
  }
  return { dispatch, open, read: () => store.loadConversationBinding(id, "chat", "p") };
}

it.each(["codex", "claude", "kimi", "droid", "custom-acp"])("reserves a %s turn before a competing service can dispatch or write", async agent => {
  const f = await setup(agent);
  const first = await f.open("one");
  const second = await f.open("two");
  try {
    await first.next();
    await expect(second.next()).rejects.toThrow(busy);
    expect(f.dispatch.mock.calls).toEqual([["one"]]);
    expect(await f.read()).toMatchObject({ pending:true,runId:"one" });
    await first.next();
  } finally { await first.return?.(); await second.return?.(); }
  expect(await f.read()).toEqual({ threadId:"native",lastMessageId:"new",runId:"one" });
  const next = await f.open("retry");
  try { expect((await next.next()).done).toBe(false); }
  finally { await next.return?.(); }
});

it.each(["codex","claude","kimi"])("keeps an unrelated %s session independent and releases on early return", async agent => {
  const f = await setup(agent);
  const first = await f.open("one");
  const other = await f.open("other", "sibling");
  try {
    await Promise.all([first.next(), other.next()]);
    expect(f.dispatch).toHaveBeenCalledTimes(2);
    await first.return?.();
    const retry = await f.open("retry");
    try { await retry.next(); } finally { await retry.return?.(); }
  } finally { await first.return?.(); await other.return?.(); }
});

it("holds the writer across processes until abrupt exit without clearing an uncertain delivery", async () => {
  const service = claimant();
  const pending = { threadId:"native",lastMessageId:"m",pending:true,runId:"previous" };
  await service.store.saveConversationBinding("profile","chat","p",pending);
  const worker = spawn(process.execPath, ["--experimental-strip-types", "--expose-gc", "--input-type=module", "-e", `
    import { acquireCliOwner, nativeHomeKey } from ${JSON.stringify(new URL("../src/cli-ownership.ts", import.meta.url).href)};
    const root = process.argv[1];
    const claim = key => acquireCliOwner(root, key, () => new Error("busy"));
    const held = [claim(["codex-chat","chat"]),claim(["native","codex",nativeHomeKey(root),"native"])];
    process.on("message", () => process.exit(held.length === 2 ? 23 : 1));
    setImmediate(() => { global.gc(); process.send(held.length); });
  `, root], { stdio:["ignore","ignore","pipe","ipc"],windowsHide:true });
  let error = "";
  worker.stderr!.on("data", data => { error += data; });
  const exit = once(worker, "exit");
  const lease = service.codexThreads.open(root);
  try {
    expect(await Promise.race([once(worker,"message").then(([count]) => count), exit.then(() => error)])).toBe(2);
    expect((await readdir(join(root,"cli-owners"))).filter(name => name.endsWith(".sqlite"))).toHaveLength(2);
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(() => service.acquireCodexConversation("chat")()).toThrow(busy);
      expect(() => lease.claim("native")).toThrow(busy);
    }
    worker.send("exit");
    expect((await exit)[0]).toBe(23);
    const release = service.acquireCodexConversation("chat");
    try {
      lease.claim("native");
      const disk = await service.store.loadConversationBinding("profile","chat","p");
      expect(disk).toEqual(pending);
      const request: ModelRequest = { sessionId:"chat" as ModelRequest["sessionId"],
        runId:"retry" as ModelRequest["runId"],tools:[],signal:new AbortController().signal,
        messages:[{id:"m",role:"user",content:"go",createdAt:""}] };
      expect(() => harnessTurnInput(request,disk)).toThrow(/unconfirmed/);
    } finally { release(); }
  } finally {
    lease.close();
    if (worker.exitCode === null && worker.signalCode === null) worker.kill();
    await exit;
  }
});

it("does not treat unreadable owner state as an available slot or overwrite it", async () => {
  const owner = claimant();
  owner.acquireCodexConversation("chat")();
  const dir = join(root,"cli-owners");
  const files = await readdir(dir);
  expect(files).toHaveLength(1);
  const path = join(dir,files[0]!);
  await writeFile(path, "broken".repeat(128));
  expect(() => owner.acquireCodexConversation("chat")()).toThrow(/storage/);
  expect(await readFile(path,"utf8")).toBe("broken".repeat(128));
  expect(() => owner.acquireCodexConversation("independent")()).not.toThrow();
});

it.each([["codex","claude"],["kimi","codex"],["droid","claude"]])(
  "prevents switching from %s to %s during a live project turn", async (from, to) => {
    const a = await setup(from), b = await setup(to);
    const first = await a.open("one"), second = await b.open("two");
    try {
      await first.next();
      await expect(second.next()).rejects.toThrow(busy);
      expect(b.dispatch).not.toHaveBeenCalled();
    } finally { await first.return?.(); await second.return?.(); }
  });

it("keeps separate project bindings independent despite equal non-Codex conversation IDs", async () => {
  const a = await setup("kimi");
  const one = await a.open("one"), two = await a.open("two", "chat", "another");
  try {
    await Promise.all([one.next(),two.next()]);
    expect(a.dispatch).toHaveBeenCalledTimes(2);
  } finally { await one.return?.(); await two.return?.(); }
});

it("does not let the wall clock or an alias grant another native thread owner", async () => {
  const home = await mkdtemp(join(root,"native-"));
  const alias = join(root,"alias");
  await symlink(home, alias, process.platform === "win32" ? "junction" : "dir");
  const a = claimant().codexThreads.open(home), b = claimant().codexThreads.open(alias);
  const now = Date.now();
  try {
    a.claim("thread");
    vi.spyOn(Date,"now").mockReturnValue(now + 86_400_000);
    expect(() => b.claim("thread")).toThrow(busy);
    a.close();
    b.claim("thread");
  } finally {
    vi.restoreAllMocks();
    a.close();
    b.close();
    await unlink(alias);
  }
});

it("releases a partial Codex reservation when another vendor holds the project chat", async () => {
  const f = await setup("claude");
  const active = await f.open("a");
  const terminal = claimant();
  try {
    await active.next();
    expect(() => terminal.acquireCodexConversation("chat","p")()).toThrow(busy);
    expect(() => terminal.acquireCodexConversation("chat","other")()).not.toThrow();
  } finally { await active.return?.(); }
  expect(() => terminal.acquireCodexConversation("chat","p")()).not.toThrow();
});

it("selects exactly one contender for simultaneous acquisition without waiting for the first to exit", async () => {
  const f = await setup("codex");
  const attempts = await Promise.all(Array.from({ length: 8 }, (_, i) => f.open(String(i))));
  try {
    const results = await Promise.allSettled(attempts.map(it => it.next()));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected" && busy.test(result.reason.message))).toHaveLength(7);
    expect(f.dispatch).toHaveBeenCalledTimes(1);
    expect(await f.read()).toMatchObject({ runId: f.dispatch.mock.calls[0]![0], pending:true });
  } finally { await Promise.all(attempts.map(it => it.return?.())); }
});
