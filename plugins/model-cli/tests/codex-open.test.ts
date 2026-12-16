import { expect, it, vi } from "vitest";
import type { ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../src/adapter";
import { CodexRuntime } from "../src/protocols/codex-runtime";
import { StdioRpc } from "../src/transport/stdio-rpc";
import { CodexThreadOwners } from "../src/codex-thread-ownership";

const archived = "session saved is archived. Run codex unarchive first.";
const missing = "no rollout found for thread id saved";
const owners = new CodexThreadOwners();
const script = `
  const options = JSON.parse(process.argv[1]);
  const send = frame => process.stdout.write(JSON.stringify(frame) + "\\n");
  let attempts = 0;
  require("node:readline").createInterface({input:process.stdin}).on("line", line => {
    const { id, method, params } = JSON.parse(line);
    const message = method === "thread/unarchive" ? options.restore :
      method === "thread/resume" ? (attempts++ ? options.again : options.message) : undefined;
    if (message) return send({id, error: {message, code: options.code ?? -32600}});
    if (method === "turn/start") {
      const turn = {id: "next", status:"completed"};
      send({id, result:{turn}});
      return send({method:"turn/completed", params:{threadId:params.threadId,turn}});
    }
    const wrong = method === "thread/unarchive" ? options.wrongRestore : options.wrong;
    const thread = {id: method === "thread/start" ? "fresh" : wrong ? "other" : "saved"};
    send({id,result:{thread}});
  });
`;

async function submit(options: {
  message?: string; code?: number; again?: string; restore?: string; wrong?: boolean;
  unsaved?: boolean; imported?: boolean; abort?: string; wrongRestore?: boolean;
}) {
  const rpc = new StdioRpc(process.execPath, ["-e", script, JSON.stringify(options)], false);
  const control = new AbortController();
  const request = rpc.request.bind(rpc);
  const calls: string[] = [];
  rpc.request = async (method, params, timeout) => {
    calls.push(method);
    try { return await request(method, params, timeout); }
    finally { if (options.abort === method) control.abort(); }
  };
  const save = vi.fn();
  const previous: ThreadBinding = { threadId: "saved", lastMessageId: "one",
    ...(!options.unsaved && { lastTurnId: "confirmed" }),
    ...(options.imported && { requireSameThread: true }) };
  const runtime = new CodexRuntime({
    codexThreads: owners, connect: async () => rpc, load: async () => previous, save, approve: async () => false,
  }, { profileId: "local", model: "m", reasoningEffort: "none" });
  let error: unknown;
  try {
    for await (const _ of runtime.run({
      sessionId: "s" as ModelRequest["sessionId"], runId: "r" as ModelRequest["runId"],
      signal: AbortSignal.any([control.signal, AbortSignal.timeout(3000)]), tools: [],
      messages: ["one","two"].map(id => ({id,role:"user",content:id,createdAt:""})),
    })) { /* drain */ }
  } catch (cause) { error = cause; }
  finally { rpc.close(); await rpc.waitForExit(); }
  return { error, calls, save };
}

it.each([
  { message: archived }, { message: "thread saved is archived", imported: true },
  { message: archived, restore: "no archived rollout found for thread id saved" },
])("resumes the original archive once %j", async options => {
  const result = await submit(options);
  expect(result.error).toBeUndefined();
  expect(result.calls).toEqual(["thread/resume", "thread/unarchive", "thread/resume", "turn/start"]);
  expect(result.save.mock.calls.at(-1)?.[1]).toMatchObject({threadId:"saved", lastTurnId:"next"});
});

it.each([
  { message: missing }, { message: missing, imported: true, unsaved: true },
  { message: missing, code: -32001, unsaved: true },
  { message: missing + "-other", unsaved: true },
  { message: "session configuration not found", unsaved: true },
  { message: "unknown thread owner", unsaved: true },
  { message: "thread unrelated already has an active writer" },
  { message: "thread saved already has an active writer", code: -32001 },
  { message: archived, wrongRestore: true },
  { message: archived, code: -32000 }, { message: "thread other is archived" },
  { message: archived, again: missing, unsaved: true }, { message: archived, again: archived },
  { message: archived, restore: "storage not found" }, { message: archived, wrong: true },
  { message: archived, abort: "thread/resume" }, { message: archived, abort: "thread/unarchive" },
])("never silently replaces known, unrelated or uncertain history %j", async options => {
  const result = await submit(options);
  expect(result.error).toBeInstanceOf(Error);
  expect(result.calls).not.toContain("thread/start");
  expect(result.calls).not.toContain("turn/start");
  expect(result.save).not.toHaveBeenCalled();
  const restores = options.message === archived && !options.code && options.abort !== "thread/resume" ? 1 : 0;
  expect(result.calls.filter(m => m === "thread/unarchive")).toHaveLength(restores);
  if (options.abort === "thread/unarchive" || options.wrongRestore) expect(result.calls).toHaveLength(2);
});

it("can recover an unsaved missing thread from explicit evidence", async () => {
  const result = await submit({ message: missing, unsaved: true });
  expect(result.calls).toEqual(["thread/resume", "thread/start", "turn/start"]);
  expect(result.save.mock.calls.at(-1)?.[1]).toMatchObject({threadId:"fresh"});
});

it("releases ownership after a failed resume so another chat can use the native thread", async () => {
  const failed = await submit({message: missing, imported: true});
  expect(failed.error).toBeInstanceOf(Error);
  const next = await submit({imported:true});
  expect(next.error).toBeUndefined();
  expect(next.calls).toEqual(["thread/resume","turn/start"]);
});
