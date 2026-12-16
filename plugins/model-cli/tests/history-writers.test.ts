import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CliAgentLaunchService } from "../src/agent-launch";
import { NativeThreadOwners } from "../src/cli-ownership";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import type { ModelRequest } from "@yomni/contracts";
import { harnessTurnInput } from "../src/protocols/session-input";
import type { HistoryRecord } from "../src/session-history";
import { sessionResume, sessionTerminalFork } from "../src/session-history-resume";

const thread = "01a17c7f-6f58-7a73-b87a-a8702ff2da17";
const busy = /active CLI turn|active Codex turn|TERMINAL_BUSY|already in use/;
let root: string, service: ConnectionService, launcher: CliAgentLaunchService;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "yomni-history-writers-"));
  service = new ConnectionService(new ConnectionStore(root), async () => {}, []);
  vi.spyOn(service, "findAgentExecutable").mockReturnValue(process.execPath);
  launcher = new CliAgentLaunchService(service);
});
afterEach(async () => {
  vi.restoreAllMocks();
  service.close();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});
const owners = (agent: string) => new NativeThreadOwners(root, agent, () => new Error("already in use"));
const history = (agent: string, home = root): HistoryRecord => ({
  id: thread, path: join(home, "history.jsonl"), root: home, messages: [{ role: "user", text: "old" }],
  entry: { agent, key: "key", cwd: root, updatedAt: new Date().toISOString(), messageCount: 1 },
});
function redeem(record: HistoryRecord, signal: AbortSignal, fork = false) {
  const launch = fork ? sessionTerminalFork(record) : sessionResume(record);
  if (!launch) throw new Error("missing launch");
  const ticket = launcher.prepareHistoryResume(launch, "project", "session");
  return launcher.redeem(ticket, "project", undefined, "session", undefined, undefined, signal);
}
const controller = () => new AbortController();

it.each(["codex", "claude", "kimi", "copilot"])(
  "blocks a second %s native writer in both directions until terminal process cleanup", async agent => {
    const owner = owners(agent).open(root);
    const native = history(agent);
    const life = controller();
    try {
      owner.claim(thread);
      await expect(redeem(native, life.signal)).rejects.toMatchObject({ code: "TERMINAL_BUSY" });
    } finally { owner.close(); }
    const program = await redeem(native, life.signal);
    if (!("release" in program)) throw new Error("missing history release");
    const second = owners(agent).open(root);
    try {
      expect(program.args.join(" ")).toContain(thread);
      expect(() => second.claim(thread)).toThrow(busy);
      await expect(redeem(native, life.signal)).rejects.toMatchObject({ code: "TERMINAL_BUSY" });
      life.abort();
      expect(program.signal.aborted).toBe(true);
      expect(() => second.claim(thread)).toThrow(busy);
      await program.release();
      second.claim(thread);
      await program.release();
      await expect(redeem(native, controller().signal)).rejects.toMatchObject({ code: "TERMINAL_BUSY" });
    } finally {
      await program.release();
      second.close();
    }
  },
);

it.each(["codex", "claude"])("allows a real %s fork and a different account alongside the original", async agent => {
  const owner = owners(agent).open(root);
  try {
    owner.claim(thread);
    const life = controller();
    const fork = await redeem(history(agent), life.signal, true);
    expect(fork.args.join(" ")).toContain("fork");
    expect("release" in fork).toBe(false);
    const independent = await redeem(history(agent, join(root, "another")), life.signal);
    if (!("release" in independent)) throw new Error("missing history release");
    await independent.release();
    await expect(redeem(history(agent), life.signal)).rejects.toMatchObject({ code: "TERMINAL_BUSY" });
  } finally { owner.close(); }
});

it.each(["abort", "launch error"] as const)("leaves no history owner after %s before PTY startup", async reason => {
  const life = controller();
  if (reason === "abort") life.abort(new Error("launch cancelled"));
  else vi.spyOn(service, "resolveAgentExecutable").mockImplementationOnce(() => { throw new Error("launch failed"); });
  await expect(redeem(history("codex"), life.signal)).rejects.toThrow(/launch/);
  const retry = await redeem(history("codex"), controller().signal);
  if (!("release" in retry)) throw new Error("missing history release");
  await retry.release();
});

it.each(["codex", "claude", "kimi"])("keeps the first %s reservation across creation of a home below an alias", async agent => {
  const account = join(root, "account");
  const alias = join(root, "别名");
  await mkdir(account);
  await symlink(account, alias, process.platform === "win32" ? "junction" : "dir");
  const first = owners(agent).open(join(alias, "new", "native"));
  const target = join(account, "new", "native");
  try {
    first.claim(thread);
    await mkdir(target, { recursive: true });
    const second = owners(agent).open(target);
    try {
      expect(() => second.claim(thread)).toThrow(busy);
      first.close();
      second.claim(thread);
      first.close();
      const third = owners(agent).open(join(alias, "new", "native"));
      try { expect(() => third.claim(thread)).toThrow(busy); }
      finally { third.close(); }
    } finally { second.close(); }
  } finally {
    first.close();
    await unlink(alias);
  }
});

it("does not admit the same Codex UUID twice with different casing or fold an opaque identifier", () => {
  const first = service.codexThreads.open(root), other = service.codexThreads.open(root);
  try {
    first.claim(thread);
    expect(() => other.claim(thread.toUpperCase())).toThrow(busy);
    first.claim(thread.toUpperCase());
    first.claim("opaque-id");
    other.claim("OPAQUE-ID");
    first.close();
    other.claim(thread.toUpperCase());
  } finally { first.close(); other.close(); }
});

async function launchContender() {
  const worker = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
    import { NativeThreadOwners } from ${JSON.stringify(new URL("../src/cli-ownership.ts", import.meta.url).href)};
    const [root, thread] = process.argv.slice(1);
    const owners = new NativeThreadOwners(root, "codex", () => new Error("busy"));
    let lease, retired;
    process.on("message", message => {
      if (message === "exit") process.exit(29);
      if (message === "release") {
        retired = lease;
        lease.close();
        lease = undefined;
      } else if (message === "stale") {
        retired.close();
      } else {
        lease ??= owners.open(root);
        try { lease.claim(thread); }
        catch (error) {
          if (error.message !== "busy") throw error;
          process.send("busy");
          return;
        }
      }
      process.send("ok");
    });
    process.send("ready");
  `, root, thread], { stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true });
  const exited = once(worker, "exit");
  let error = "";
  worker.stderr!.on("data", data => { error += data; });
  const receive = async () => {
    const stop = new AbortController();
    try {
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
      return await Promise.race([
        once(worker, "message", { signal }).then(([message]) => String(message)),
        once(worker, "exit", { signal }).then(() => { throw new Error(error || "premature exit"); }),
      ]);
    } finally { stop.abort(); }
  };
  const close = async () => {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill();
    await exited;
  };
  try { expect(await receive()).toBe("ready"); }
  catch (cause) { await close(); throw cause; }
  return {
    ask: (message: string) => {
      const received = receive();
      worker.send(message);
      return received;
    },
    async crash() {
      worker.send("exit");
      expect((await exited)[0]).toBe(29);
    },
    close,
  };
}

it("elects one live writer after a real process exits, despite clock jumps and repeated stale releases", async () => {
  const workers: Awaited<ReturnType<typeof launchContender>>[] = [];
  const clock = Date.now();
  const local = service.codexThreads.open(root);
  try {
    for (let i = 0; i < 4; i++) workers.push(await launchContender());
    const [original, retired, ...peers] = workers;
    expect(await retired!.ask("claim")).toBe("ok");
    expect(await retired!.ask("release")).toBe("ok");
    expect(await original!.ask("claim")).toBe("ok");
    for (const delta of [86_400_000, -86_400_000, 0]) {
      vi.spyOn(Date, "now").mockReturnValue(clock + delta);
      expect(() => local.claim(thread)).toThrow(busy);
      expect(await original!.ask("claim")).toBe("ok");
      expect(await retired!.ask("claim")).toBe("busy");
    }
    vi.restoreAllMocks();
    await original!.crash();
    const results = await Promise.all(peers.map(peer => peer.ask("claim")));
    expect([...results].sort()).toEqual(["busy", "ok"]);
    const winner = peers[results.indexOf("ok")]!;
    const loser = peers[results.indexOf("busy")]!;
    for (let i = 0; i < 2; i++) {
      expect(await retired!.ask("stale")).toBe("ok");
      expect(await winner.ask("claim")).toBe("ok");
      expect(await loser.ask("claim")).toBe("busy");
      expect(() => local.claim(thread)).toThrow(busy);
    }
    await winner.crash();
    local.claim(thread);
    expect(await loser.ask("claim")).toBe("busy");
    local.close();
    expect(await loser.ask("claim")).toBe("ok");
    expect(await loser.ask("release")).toBe("ok");
    expect((await readdir(join(root, "cli-owners"))).filter(name => name.endsWith(".sqlite"))).toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    local.close();
    await Promise.all(workers.map(worker => worker.close()));
  }
}, 30_000);

it.each(["queued", "accepted"] as const)("keeps an unresolved %s handover across two writer restarts without resending", async stage => {
  const previous = { threadId: thread, lastMessageId: "previous", runId: "before" };
  const pending = { ...previous, lastMessageId: "latest", runId: "interrupted", pending: true,
    ...(stage === "accepted" && { pendingTurnId: "native-turn" }) };
  const reader = new ConnectionStore(root);
  const read = () => reader.loadConversationBinding("local", "session", "project");
  const initial = await launchContender();
  try {
    expect(await initial.ask("claim")).toBe("ok");
    await service.store.saveConversationBinding("local", "session", "project", pending);
    expect(await read()).toEqual(pending);
    await initial.crash();
  } finally { await initial.close(); }
  for (let i = 0; i < 2; i++) {
    const resumed = await launchContender();
    try {
      expect(await resumed.ask("claim")).toBe("ok");
      const fresh = new ConnectionStore(root);
      const current = await fresh.loadConversationBinding("local", "session", "project");
      expect(current).toEqual(pending);
      const request: ModelRequest = {
        sessionId: "session" as ModelRequest["sessionId"], runId: "retry" as ModelRequest["runId"],
        signal: new AbortController().signal, tools: [],
        messages: [{ role: "user", id: "latest", content: "same", createdAt: "" }],
      };
      expect(() => harnessTurnInput(request, current)).toThrow(/unconfirmed/);
      await fresh.restoreUnsent("local", "session", { shared: true, project: "project" },
        { ...pending, runId: "other" }, previous);
      if (stage === "accepted")
        await fresh.restoreUnsent("local", "session", { shared: true, project: "project" }, pending, previous);
      expect(await read()).toEqual(pending);
      await resumed.crash();
    } finally { await resumed.close(); }
    expect(await read()).toEqual(pending);
  }
  const confirmed = { ...previous, lastMessageId: "latest", runId: "interrupted", lastTurnId: "native-turn" };
  const final = new ConnectionStore(root);
  await final.saveConversationBinding("local", "session", "project", confirmed);
  await service.store.restoreUnsent("local", "session", { shared: true, project: "project" }, pending, previous);
  expect(await read()).toEqual(confirmed);
}, 30_000);

it.each([
  ["environment", ["-u", "CODEX_HOME", "-u", "ORCA_CODEX_HOME", "codex"]],
  ["user", ["-u", "dev", "codex"]],
] as const)("checks the native owner before a resume behind %s launcher arguments", async (kind, args) => {
  // These are argument arrays supplied by a resolver; no wrapper is executed.
  const resolve = vi.spyOn(service, "resolveAgentExecutable").mockReturnValue({
    executable: kind === "environment" ? "env" : "sudo", args: [...args],
  });
  const lease = service.codexThreads.open(root);
  try {
    lease.claim(thread);
    await expect(redeem(history("codex"), controller().signal)).rejects.toMatchObject({ code: "TERMINAL_BUSY" });
    expect(resolve).not.toHaveBeenCalled();
  } finally { lease.close(); }
  const program = await redeem(history("codex"), controller().signal);
  if (!("release" in program)) throw new Error("missing history release");
  try {
    expect(program.args.slice(0, args.length)).toEqual(args);
    expect(program.args).toEqual(expect.arrayContaining(["resume", thread]));
  } finally { await program.release(); }
});

it("reuses a live claim for its owner only and frees an unused reservation without changing another owner", () => {
  const first = owners("kimi").open(root);
  const second = owners("kimi").open(root);
  const observer = owners("kimi").open(root);
  try {
    first.claim(thread);
    first.claim(thread);
    second.claim("unrelated");
    expect(() => second.claim(thread)).toThrow(busy);
    first.close();
    observer.claim(thread);
    first.close();
    expect(() => second.claim(thread)).toThrow(busy);
    expect(() => observer.claim("unrelated")).toThrow(busy);
    observer.close();
    second.claim(thread);
    expect(() => observer.claim(thread)).toThrow(/unavailable/);
  } finally {
    first.close();
    second.close();
    observer.close();
  }
});
