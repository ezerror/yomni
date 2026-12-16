import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type {
  AgentEvent,
  ModelRequest,
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts";
import { NativePiRuntime } from "../../src/pi/native-runtime";
import { PiPackageStore } from "../../src/pi/package-store";
import {
  PiSessionFile,
  piConversationDirectory,
  readPiChatBinding,
} from "../../src/pi/session-file";
import { preparePiHandoff } from "../../src/pi/terminal-handoff";
import { recordMessages } from "@yomni/plugin-sdk/conversation-records";

vi.mock("node:fs/promises", { spy: true });
const real =
  await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const homes: string[] = [];
afterEach(async () => {
  vi.mocked(rename).mockReset();
  vi.mocked(rm).mockReset();
  for (const home of homes.splice(0))
    await real.rm(home, { recursive: true, force: true });
});

async function fixture() {
  const storage = await mkdtemp(join(tmpdir(), "pi-receipt-"));
  homes.push(storage);
  const sessionId = "chat" as ModelRequest["sessionId"];
  const directory = piConversationDirectory(storage, sessionId);
  await mkdir(directory, { recursive: true });
  const file = PiSessionFile.create(storage, directory);
  const entry = join(storage, "rpc.mjs");
  const trace = join(storage, "received");
  await writeFile(trace, "");
  await writeFile(
    entry,
    `
    import { createInterface } from "node:readline";
    import { appendFileSync } from "node:fs";
    const emit = data => console.log(JSON.stringify(data));
    let command;
    for await(const line of createInterface({input: process.stdin})) {
      const {id,type,message} = JSON.parse(line);
      if(type==="prompt"){
        appendFileSync(${JSON.stringify(trace)}, message+"\\n");
        command = message;
        if(message==="drop" || message==="/compact") process.exit(0);
        if(command==="/reject") {
          emit({type:"response", id, success:false, error:"private Pi refusal"});
          continue;
        }
        if(command==="/malformed") {
          emit({type:"response", id, error:"no success flag"});
          continue;
        }
      }
      if(type==="get_state" && command?.startsWith("/detached")) {
        emit({type:"response", id, success:true, data:command.endsWith("-gone")
          ? {sessionFile:${JSON.stringify(file.file + ".missing")}} : {}});
        continue;
      }
      if(type==="get_session_stats" && command==="/stats-error") {
        emit({type:"response", id, success:false, error:"private usage details"});
        continue;
      }
      emit({type:"response", id, success:true, data:{sessionFile:${JSON.stringify(file.file)}, disposition:"handled"}});
    }
  `,
  );
  const packages = new PiPackageStore(
    join(storage, "native"),
    async () => entry,
    () => join(storage, "cli"),
  );
  const signal = new AbortController().signal;
  const messages: ModelRequest["messages"] = [
    {
      id: "m",
      role: "user",
      content: "normal",
      createdAt: new Date().toISOString(),
    },
  ];
  const diagnostic = vi.fn();
  const run = async (input = "normal", stop = signal) => {
    const runtime = new NativePiRuntime(
      {
        model: {
          async *stream() {
            throw new Error("unexpected model request");
          },
        },
      },
      {
        storage,
        diagnostic,
        assets: resolve("assets/pi"),
        packages,
        approve: async () => false,
        interaction: async () => undefined,
      },
    );
    const events: AgentEvent["type"][] = [];
    for await (const e of runtime.run({
      sessionId,
      runId: "test" as ModelRequest["runId"],
      tools: [],
      signal: stop,
      workspacePath: storage,
      messages: [{ ...messages[0]!, content: input }],
    }))
      events.push(e.type);
    return events;
  };
  const open = () =>
    preparePiHandoff(
      {
        storagePath: storage,
        signal,
        services: {
          recordsQuery: {
            call: async () => ({
              id: sessionId,
              revision: 1,
              messages: recordMessages(messages),
            }),
          },
          recordsWrite: { call: vi.fn() },
        },
      } as unknown as PluginContext,
      {
        sessionId,
        signal,
        caller: "yomni.terminal",
        depth: 0,
      } as ServiceCallContext,
      packages,
    );
  return {
    run,
    diagnostic,
    open,
    directory,
    pending: join(directory, "yomni-pending.json"),
    state: join(directory, "yomni-state.json"),
    received: () => readFile(trace, "utf8"),
  };
}

it.each(["none", "older", "replaced"])(
  "cancels before prompt delivery without overwriting a %s pending receipt",
  async (mode) => {
    const f = await fixture();
    const abort = new AbortController();
    const old = '{ "inputKey": "older", "detail": true }\n';
    if (mode === "older") await writeFile(f.pending, old);
    vi.mocked(rename).mockImplementation(async (from, to) => {
      await real.rename(from, to);
      if (to === f.pending && !abort.signal.aborted) {
        if (mode === "replaced") await writeFile(f.pending, old);
        abort.abort(new Error("stop here"));
      }
    });
    await expect(f.run("normal", abort.signal)).rejects.toThrow("stop here");
    expect(await f.received()).toBe("");
    if (mode === "none")
      await expect(readFile(f.pending)).rejects.toMatchObject({
        code: "ENOENT",
      });
    else expect(await readFile(f.pending, "utf8")).toBe(old);
    await expect(f.run()).resolves.toContain("completed");
    expect(await f.received()).toBe("normal\n");
  },
);

it.runIf(process.platform === "win32").each(["pending", "state"] as const)(
  "retries only the local %s rename on a transient lock",
  async (key) => {
    const f = await fixture();
    let failures = 0;
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (to === f[key] && ++failures === 1)
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      await real.rename(from, to);
    });
    await expect(f.run()).resolves.toContain("completed");
    expect(failures).toBe(2);
    expect(await f.received()).toBe("normal\n");
    expect(await readPiChatBinding(f.directory)).toHaveProperty("inputKey");
    await expect(f.run()).rejects.toThrow(/already been delivered/);
    expect(await f.received()).toBe("normal\n");
  },
);

it.each(["pending", "state"] as const)(
  "refuses a failed %s write without leaking a temp file or replaying a handed input",
  async (key) => {
    const f = await fixture();
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (to === f[key])
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      await real.rename(from, to);
    });
    await expect(f.run()).rejects.toThrow("disk full");
    expect(await f.received()).toBe(key === "pending" ? "" : "normal\n");
    expect(
      (await readdir(f.directory)).filter((name) => name.endsWith(".tmp")),
    ).toEqual([]);
    vi.mocked(rename).mockReset();
    if (key === "pending")
      await expect(f.run()).resolves.toContain("completed");
    else await expect(f.run()).rejects.toThrow(/unconfirmed/);
    expect(await f.received()).toBe("normal\n");
  },
);

it("preserves uncertainty after an actual prompt reaches a disconnected process", async () => {
  const f = await fixture();
  await expect(f.run("drop")).rejects.toThrow(/stopped/);
  await expect(f.run("drop")).rejects.toThrow(/unconfirmed/);
  await expect(f.open()).rejects.toMatchObject({ code: "TERMINAL_PENDING" });
  expect(await f.received()).toBe("drop\n");
});

it("uses a committed receipt for chat and terminal if pending cleanup failed", async () => {
  const f = await fixture();
  vi.mocked(rm).mockImplementation(async (path, opts) => {
    if (path === f.pending)
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    await real.rm(path, opts);
  });
  await expect(f.run()).resolves.toContain("completed");
  await expect(readFile(f.pending, "utf8")).resolves.toContain("inputKey");
  expect(f.diagnostic).toHaveBeenCalledWith(
    expect.objectContaining({
      operation: "cli.pi.receipt.cleanup",
      level: "warn",
    }),
    "chat",
  );
  await expect(f.run()).rejects.toThrow(/already been delivered/);
  const handoff = await f.open();
  handoff.release();
  await writeFile(f.pending, JSON.stringify({ inputKey: "unconfirmed-other" }));
  await expect(f.open()).rejects.toMatchObject({ code: "TERMINAL_PENDING" });
  expect(await f.received()).toBe("normal\n");
});

it.each(["legacy", "other"])(
  "blocks a %s marker even if the text matches a saved turn",
  async (mode) => {
    const f = await fixture();
    await f.run();
    const { inputKey } = (await readPiChatBinding(f.directory))!;
    await writeFile(
      f.pending,
      JSON.stringify({
        inputKey,
        receiptId: mode === "legacy" ? undefined : "later",
      }),
    );
    await expect(f.run()).rejects.toThrow(/unconfirmed/);
    await expect(f.open()).rejects.toMatchObject({ code: "TERMINAL_PENDING" });
    expect(await f.received()).toBe("normal\n");
  },
);

it("leaves a command with a lost reply uncertain and preserves the last saved state", async () => {
  const f = await fixture();
  await f.run();
  const saved = await readFile(f.state, "utf8");
  await expect(f.run("/compact")).rejects.toThrow(/stopped/);
  await expect(f.run("/compact")).rejects.toThrow(/unconfirmed/);
  expect(await readFile(f.state, "utf8")).toBe(saved);
  expect(await f.received()).toBe("normal\n/compact\n");
});

it.each(["{", "{}", "null", '{"inputKey":"k","outcome":"completed"}',
  '{"inputKey":"k","receiptId":"r","outcome":"unknown"}'])(
  "refuses a damaged delivery record %s in either surface",
  async (text) => {
    const f = await fixture();
    await writeFile(f.pending, text);
    await expect(f.run()).rejects.toThrow();
    await expect(f.open()).rejects.toMatchObject({ code: "TERMINAL_PENDING" });
    expect(await f.received()).toBe("");
    expect(await readFile(f.pending, "utf8")).toBe(text);
  },
);

it.each(["/detached", "/detached-gone"])(
  "retains the delivered command receipt without inventing a Pi file for %s",
  async command => {
    const f = await fixture();
    await expect(f.run(command)).resolves.toContain("completed");
    await expect(readFile(f.state)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(f.run(command)).rejects.toThrow(/already been delivered/);
    expect(await f.received()).toBe(command + "\n");
    await expect(f.run("fresh")).resolves.toContain("completed");
    expect(await f.received()).toBe(command + "\nfresh\n");
  },
);

it("keeps a definite Pi command rejection through a restart without persisting the private reason", async () => {
  const f = await fixture();
  await f.run();
  const state = await readFile(f.state, "utf8");
  await expect(f.run("/reject")).rejects.toThrow("private Pi refusal");
  await expect(f.run("/reject")).rejects.toMatchObject({ method: "prompt" });
  expect(await f.received()).toBe("normal\n/reject\n");
  expect(await readFile(f.state, "utf8")).toBe(state);
  expect(await readFile(f.pending, "utf8")).not.toMatch(/private|\/reject/);
  await expect(f.run("another")).resolves.toContain("completed");
  expect(await f.received()).toBe("normal\n/reject\nanother\n");
});

it("does not guess a definite command refusal from a malformed Pi response", async () => {
  const f = await fixture();
  await expect(f.run("/malformed")).rejects.toThrow();
  await expect(f.run("/malformed")).rejects.toThrow(/unconfirmed/);
  expect(await f.received()).toBe("/malformed\n");
});

it("keeps a rejected Pi command reserved when its terminal receipt cannot be saved", async () => {
  const f = await fixture();
  let writes = 0;
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (to === f.pending && ++writes === 2)
      throw Object.assign(new Error("receipt storage refused"), { code: "ENOSPC" });
    await real.rename(from, to);
  });
  await expect(f.run("/reject")).rejects.toThrow("private Pi refusal");
  expect(writes).toBe(2);
  expect(JSON.stringify(f.diagnostic.mock.calls)).toContain("cli.pi.receipt.settle");
  expect(JSON.stringify(f.diagnostic.mock.calls)).not.toMatch(/private Pi refusal|receipt storage refused/);
  vi.mocked(rename).mockReset();
  await expect(f.run("/reject")).rejects.toThrow(/unconfirmed/);
  expect(await f.received()).toBe("/reject\n");
});

it("reports lost Pi usage separately after committing a completed command", async () => {
  const f = await fixture();
  await expect(f.run("/stats-error")).resolves.toContain("completed");
  await expect(f.run("/stats-error")).rejects.toThrow(/already been delivered/);
  expect(await f.received()).toBe("/stats-error\n");
  const log = JSON.stringify(f.diagnostic.mock.calls);
  expect(log).toContain("cli.pi.stats");
  expect(log).not.toContain("private usage details");
});

it("keeps the Pi handover if command acknowledgement storage fails without a native file", async () => {
  const f = await fixture();
  let writes = 0;
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (to === f.pending && ++writes === 2)
      throw Object.assign(new Error("command receipt unavailable"), { code: "ENOSPC" });
    await real.rename(from, to);
  });
  await expect(f.run("/detached")).rejects.toThrow("command receipt unavailable");
  vi.mocked(rename).mockReset();
  await expect(f.run("/detached")).rejects.toThrow(/unconfirmed/);
  await expect(f.open()).rejects.toMatchObject({ code: "TERMINAL_PENDING" });
  expect(await f.received()).toBe("/detached\n");
});
