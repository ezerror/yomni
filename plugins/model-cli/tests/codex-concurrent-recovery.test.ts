import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import { CodexThreadOwners } from "../src/codex-thread-ownership";
import { CodexRuntime } from "../src/protocols/codex-runtime";
import { StdioRpc } from "../src/transport/stdio-rpc";

const server = String.raw`
  const mode = process.argv[1];
  const send = frame => process.stdout.write(JSON.stringify(frame) + "\n");
  const thread = {id: "same", name: mode};
  const turn = {id: "new-turn"};
  let held;
  require("node:readline").createInterface({input: process.stdin}).on("line", line => {
    const {id,method,params} = JSON.parse(line);
    if (method === "thread/resume" || method === "thread/start") {
      if (method === "thread/resume" && params.threadId !== thread.id) throw Error("wrong thread");
      if (mode === "refuse") return send({id,error:{code:-32600,message:"no rollout found for thread id same"}});
      if (mode === "timeout") { held = id; return; }
      return send({id,result:{thread}});
    }
    if (method === "fixture/late") {
      send({id:held,result:{thread}});
      send({method:"turn/started",params:{threadId:thread.id,turn:{id:"late-old"}}});
      return send({id,result:{delivered:held !== undefined}});
    }
    if (method === "turn/interrupt") {
      if (params.threadId !== thread.id || params.turnId !== "late-old") throw Error("wrong target");
      return send({id,result:{}});
    }
    if (method === "turn/start") {
      if (mode === "late-turn") { held = id; return; }
      send({id,result:{turn}});
      return send({method:"turn/started",params:{threadId:thread.id,turn}});
    }
    if (method === "fixture/finish") {
      return send({method:"turn/completed",params:{
        threadId:thread.id,turn:{...turn,status:"completed"}
      }});
    }
    send({id,error:{message:"unexpected "+method}});
  });
`;

let root: string;
const processes = new Set<StdioRpc>();
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "codex-resume-"));
});
afterEach(async () => {
  for (const rpc of processes) rpc.close();
  await Promise.all([...processes].map((rpc) => rpc.waitForExit()));
  processes.clear();
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
});

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function chat(name: string, mode: "timeout" | "refuse" | "live") {
  const control = new AbortController();
  const failed = gate(),
    release = gate(),
    started = gate();
  const saved = vi.fn(async () => {});
  const seen: unknown[] = [],
    methods: string[] = [];
  let rpc: StdioRpc | undefined;
  let delivered = false;
  const connect = vi.fn(async () => {
    const channel = new StdioRpc(
      process.execPath,
      ["-e", server, mode],
      false,
      { cwd: root },
    );
    processes.add(channel);
    rpc = channel;
    const request = channel.request.bind(channel);
    channel.request = async (method, params, timeout) => {
      methods.push(method);
      try {
        return await request(
          method,
          params,
          mode === "timeout" && method === "thread/resume" ? 60 : timeout,
        );
      } catch (error) {
        if (method === "thread/resume" && mode !== "live") {
          failed.resolve();
          await release.promise;
          if (mode === "timeout")
            delivered = (await request("fixture/late")).delivered;
        }
        throw error;
      }
    };
    channel.subscribe((message) => {
      if (message.method === "turn/started") started.resolve();
    });
    return channel;
  });
  const runtime = new CodexRuntime(
    {
      codexThreads: new CodexThreadOwners(root),
      isolatedHome: root,
      connect,
      save: saved,
      approve: async () => false,
      load: async () => ({
        threadId: "same",
        lastMessageId: "one",
        lastTurnId: "original",
        requireSameThread: true,
      }),
    },
    { profileId: "local", model: "m", reasoningEffort: "none" },
  );
  const run = async () => {
    for await (const event of runtime.run({
      sessionId: name as ModelRequest["sessionId"],
      runId: name as ModelRequest["runId"],
      signal: AbortSignal.any([control.signal, AbortSignal.timeout(8000)]),
      tools: [],
      workspacePath: root,
      messages: ["one", name].map((id) => ({
        id,
        role: "user",
        content: id,
        createdAt: "",
      })),
    }))
      seen.push(event);
  };
  return {
    failed,
    release,
    started,
    run,
    saved,
    connect,
    seen,
    methods,
    delivered: () => delivered,
    close: () => {
      control.abort();
      rpc?.close();
    },
    finish: () => rpc!.notify("fixture/finish"),
  };
}

it.each(["timeout", "refuse"] as const)(
  "keeps the successor turn alive after old resume %s and late close",
  async (mode) => {
    const old = chat("old", mode),
      current = chat("new", "live");
    const oldResult = old.run().then(
      () => "unexpected success",
      (error) => String(error),
    );
    try {
      await old.failed.promise;
      // No second process should be launched while the first one still owns the thread.
      await expect(current.run()).rejects.toThrow(/TERMINAL_BUSY/);
      expect(current.connect).not.toHaveBeenCalled();
      old.release.resolve();
      expect(await oldResult).toMatch(
        mode === "timeout"
          ? /timed out: thread\/resume/
          : /no rollout found for thread id same/,
      );
      if (mode === "timeout") expect(old.delivered()).toBe(true);
      expect(old.seen).toEqual([]);
      expect(old.saved).not.toHaveBeenCalled();
      expect(old.methods).toEqual(["thread/resume"]);

      const completed = current.run();
      await Promise.race([
        current.started.promise,
        completed.then(() => {
          throw Error("no new turn");
        }),
      ]);
      old.close();
      const third = chat("third", "live");
      await expect(third.run()).rejects.toThrow(/TERMINAL_BUSY/);
      expect(third.connect).not.toHaveBeenCalled();
      current.finish();
      await completed;
      expect(old.methods).toEqual(["thread/resume"]);
      expect(current.methods).toEqual(["thread/resume", "turn/start"]);
      expect(current.saved).toHaveBeenLastCalledWith(
        "new",
        expect.objectContaining({
          threadId: "same",
          lastTurnId: "new-turn",
          lastMessageId: "new",
        }),
      );
    } finally {
      old.release.resolve();
      old.close();
      current.close();
      await oldResult;
    }
  },
  12000,
);

it.each(["thread/start", "thread/resume", "turn/start"])(
  "quarantines a genuinely late %s reply and its stale notifications on the private pipe", async method => {
    const save = vi.fn(async (_session: string, _binding: import("../src/adapter").ThreadBinding) => {});
    const old = new AbortController();
    const methods: string[][] = [];
    const interrupts: unknown[] = [];
    const owners = new CodexThreadOwners(root);
    const late = vi.fn();
    const runtime = new CodexRuntime({
      codexThreads: owners, isolatedHome: root,
      connect: async () => {
        const first = methods.length === 0;
        const mode = first ? (method === "turn/start" ? "late-turn" : "timeout") : "live";
        const channel = new StdioRpc(process.execPath, ["-e", server, mode], false, { cwd: root });
        processes.add(channel);
        const calls: string[] = [];
        methods.push(calls);
        const request = channel.request.bind(channel);
        channel.subscribe(message => {
          if (message.method !== "turn/started") return;
          if (first) late(message.params?.turn?.id);
          else channel.notify("fixture/finish");
        });
        channel.request = async (current, params, timeout) => {
          calls.push(current);
          if (current === "turn/interrupt") interrupts.push(params);
          try { return await request(current, params, first && current === method ? 100 : timeout); }
          catch (error) {
            if (first && current === method) {
              if (method === "turn/start") old.abort();
              const issued = await request("fixture/late", {}, 2500);
              expect(issued.delivered).toBe(true);
            }
            throw error;
          }
        };
        return channel;
      },
      save, approve: async () => false,
      load: async () => method === "thread/resume"
        ? { threadId: "same", lastMessageId: "old", requireSameThread: true } : undefined,
    }, { profileId: "local", model: "m", reasoningEffort: "none" });
    const output: string[] = [];
    async function run(signal: AbortSignal) {
      for await (const event of runtime.run({
        sessionId: "same-chat" as ModelRequest["sessionId"], runId: "send" as ModelRequest["runId"],
        signal, tools: [], workspacePath: root,
        messages: (method === "thread/resume" ? ["old", "new"] : ["new"])
          .map(id => ({ id, role: "user", content: id, createdAt: "" })),
      })) output.push(event.type);
    }
    await expect(run(old.signal)).rejects.toThrow("timed out: " + method);
    await Promise.all([...processes].map(proc => proc.processClosed));
    expect(late).toHaveBeenCalledExactlyOnceWith("late-old");
    if (method === "turn/start") {
      expect(interrupts).toEqual([{ threadId: "same", turnId: "late-old" }]);
      expect(save).toHaveBeenCalledOnce();
      expect(save.mock.calls[0]![1]).toMatchObject({ pending: true, lastMessageId: "new" });
      expect(save.mock.calls[0]![1].pendingTurnId).toBeUndefined();
      expect(methods).toEqual([["thread/start", "turn/start", "turn/interrupt"]]);
      expect(output).not.toContain("completed");
    } else {
      expect(methods).toEqual([[method]]);
      expect(save).not.toHaveBeenCalled();
      expect(output).toEqual([]);
      await run(AbortSignal.timeout(6000));
      expect(methods).toEqual([[method], [method, "turn/start"]]);
      expect(save.mock.calls.at(-1)![1]).toMatchObject({ lastTurnId: "new-turn", threadId: "same" });
      expect(output.filter(type => type === "completed")).toHaveLength(1);
      expect(interrupts).toEqual([]);
    }
  }, 12000,
);
