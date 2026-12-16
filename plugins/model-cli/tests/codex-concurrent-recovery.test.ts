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
    if (method === "thread/resume") {
      if (params.threadId !== thread.id) throw Error("wrong thread");
      if (mode === "refuse") return send({id,error:{code:-32600,message:"no rollout found for thread id same"}});
      if (mode === "timeout") { held = id; return; }
      return send({id,result:{thread}});
    }
    if (method === "fixture/late") {
      send({id:held,result:{thread}});
      send({method:"turn/started",params:{threadId:thread.id,turn:{id:"late-old"}}});
      return send({id,result:{delivered:held !== undefined}});
    }
    if (method === "turn/start") {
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
