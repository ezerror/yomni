import { afterEach, expect, it, vi } from "vitest";
vi.mock("node-pty", () => ({ spawn: vi.fn() }));
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../../../packages/plugin-host/src/permission-registry";
import { ProcessCommandService } from "../src/main/processes/process-command-service";
import type { ProcessReadResult, ProcessSnapshot } from "@yomni/contracts";
import { requiredHostCapabilities } from "@yomni/contracts";
import { parsePluginManifest } from "@yomni/plugin-host";
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
});
async function fixture(
  start?: ConstructorParameters<typeof ProcessCommandService>[2],
  bindingValid?: ConstructorParameters<typeof ProcessCommandService>[3],
  linkedRoots?: ConstructorParameters<typeof ProcessCommandService>[4],
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yomni-process-")));
  let enabled = true,
    scope = new AbortController();
  const account = new AbortController();
  const commands = new CommandRegistry(
    () => enabled,
    () => ["yomni.process.spawn"],
    () => scope.signal,
  );
  const runtime = {
    commands,
    permissions: new PermissionRegistry(),
    lifetime: () => ({ signal: scope.signal }),
    executionSignal: () => scope.signal,
  };
  const service = new ProcessCommandService(
    runtime as never,
    () => account.signal,
    start,
    bindingValid,
    linkedRoots,
  );
  service.register();
  const context = {
    projectId: "p",
    sessionId: "s",
    workspacePath: root,
    runId: "r",
    signal: new AbortController().signal,
  };
  const call = (
    id: string,
    input: unknown,
    ctx: import("@yomni/contracts").ToolContext = context,
    owner = "example.test",
  ) =>
    commands.executeBound(
      owner,
      id,
      input,
      ctx,
      { id: owner, sessionId: ctx.sessionId, locale: "en" },
      [id],
    );
  cleanup.push(async () => {
    account.abort();
    await new Promise((r) => setTimeout(r, 50));
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });
  return {
    root,
    commands,
    service,
    context,
    call,
    account,
    revoke() {
      enabled = false;
      scope.abort();
    },
    enable() {
      scope = new AbortController();
      enabled = true;
    },
  };
}
it("runs only session-scoped processes in a still-attached directory",async()=>{
  const linked=await realpath(await mkdtemp(join(tmpdir(),"yomni-linked-process-")));
  cleanup.push(()=>rm(linked,{recursive:true,force:true}));
  let attached=true;
  const start=vi.fn(async()=>({stop(){},write(){},resize(){}}));
  const f=await fixture(start,undefined,async(ctx,callers)=>attached && ctx.sessionId==="s" && callers.every(id=>id==="example.test") ? [linked] : []);
  const input={mode:"pipe",executable:"fixture",cwd:linked};
  await expect(f.call("yomni.process.start",input)).resolves.toMatchObject({status:"running"});
  await expect(f.call("yomni.process.start",{...input,scope:"project"})).rejects.toThrow();
  await expect(f.call("yomni.process.start",input,{...f.context,sessionId:"other"})).rejects.toThrow();
  attached=false;
  await expect(f.call("yomni.process.start",input)).rejects.toThrow();
  expect(start).toHaveBeenCalledTimes(1);
});
it("registers reserved commands and derives process permission from consumed declarations", async () => {
  const f = await fixture();
  expect(() =>
    f.commands.register("yomni.process", [], f.account.signal),
  ).toThrow("reserved");
  expect(await f.call("yomni.process.list", {})).toEqual([]);
  const manifest = parsePluginManifest({
    apiVersion: 1,
    id: "example.consumer",
    name: "Consumer",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
    declarations: {
      consumes: {
        commands: [
          { id: "yomni.process.start", reason: "Run approved programs" },
        ],
      },
    },
  });
  expect(manifest.permissions).toContain("yomni.process.spawn");
  expect(
    requiredHostCapabilities(manifest)["yomni.plugin.process.commands"],
  ).toBe(1);
});
it("checks the workspace binding under host authority before starting a scoped process", async () => {
  let commands: CommandRegistry;
  const verify = vi.fn(async () => commands.currentContext() === undefined);
  const start = vi.fn(async () => {
    expect(commands.currentContext()?.projectId).toBe("p");
    return { stop() {}, write() {}, resize() {} };
  });
  const f = await fixture(start, verify);
  commands = f.commands;
  await expect(
    f.call("yomni.process.start", {
      mode: "pipe",
      executable: "fixture",
      cwd: f.root,
    }),
  ).resolves.toMatchObject({ status: "running" });
  expect(verify).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "p",
      sessionId: "s",
      workspacePath: f.root,
    }),
  );
  expect(start).toHaveBeenCalledOnce();
});
it("a directory mapping changed during startup rolls back the late process", async () => {
  let valid = true,
    resolve!: (value: any) => void;
  const stop = vi.fn();
  const f = await fixture(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
    async () => valid,
  );
  const pending = f.call("yomni.process.start", {
    mode: "pty",
    executable: "fake",
    cwd: f.root,
  });
  const rejected = expect(pending).rejects.toThrow("binding changed");
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  valid = false;
  resolve({ stop, write() {}, resize() {} });
  await rejected;
  expect(stop).toHaveBeenCalledOnce();
});
it("reads real UTF-8 stdout/stderr and exit with cumulative cursors", async () => {
  const f = await fixture();
  const process = (await f.call("yomni.process.start", {
    mode: "pipe",
    executable: globalThis.process.execPath,
    env: globalThis.process.versions.electron
      ? { ELECTRON_RUN_AS_NODE: "1" }
      : {},
    args: ["-e", "process.stdout.write('中文');process.stderr.write('err')"],
    cwd: f.root,
  })) as ProcessSnapshot;
  let cursor = 0,
    text = "",
    result: ProcessReadResult;
  do {
    result = (await f.call("yomni.process.read", {
      processId: process.processId,
      cursor,
      waitMs: 1000,
    })) as ProcessReadResult;
    text += result.chunks.map((c) => c.data).join("");
    cursor = result.nextCursor;
  } while (result.status !== "exited" || result.hasMore);
  expect(text).toContain("中文");
  expect(text).toContain("err");
  expect(result.exit?.code).toBe(0);
});
it("closes pipe stdin so a hook process can read JSON until EOF", async () => {
  const f = await fixture();
  const process = (await f.call("yomni.process.start", {
    mode: "pipe",
    executable: globalThis.process.execPath,
    env: globalThis.process.versions.electron
      ? { ELECTRON_RUN_AS_NODE: "1" }
      : {},
    args: [
      "-e",
      "let text='';process.stdin.on('data',c=>text+=c);process.stdin.on('end',()=>process.stdout.write(JSON.parse(text).event))",
    ],
    cwd: f.root,
    stdin: true,
  })) as ProcessSnapshot;
  await f.call("yomni.process.write", {
    processId: process.processId,
    data: '{"event":"beforePrompt"}',
  });
  await f.call("yomni.process.close-stdin", { processId: process.processId });
  let cursor = 0,
    output = "",
    read: ProcessReadResult;
  do {
    read = (await f.call("yomni.process.read", {
      processId: process.processId,
      cursor,
      waitMs: 1000,
    })) as ProcessReadResult;
    cursor = read.nextCursor;
    output += read.chunks.map((chunk) => chunk.data).join("");
  } while (read.status !== "exited" || read.hasMore);
  expect(output).toBe("beforePrompt");
  expect(read.exit?.code).toBe(0);
});

async function startPipe(
  f: Awaited<ReturnType<typeof fixture>>,
  source: string,
  timeoutMs = 5000,
) {
  return (await f.call("yomni.process.start", {
    mode: "pipe",
    executable: globalThis.process.execPath,
    env: globalThis.process.versions.electron
      ? { ELECTRON_RUN_AS_NODE: "1" }
      : {},
    args: ["-e", source],
    cwd: f.root,
    stdin: true,
    timeoutMs,
  })) as ProcessSnapshot;
}
async function readToExit(
  f: Awaited<ReturnType<typeof fixture>>,
  resource: ProcessSnapshot,
) {
  let cursor = 0,
    stdout = "",
    stderr = "",
    read: ProcessReadResult;
  do {
    read = (await f.call("yomni.process.read", {
      processId: resource.processId,
      cursor,
      waitMs: 1000,
    })) as ProcessReadResult;
    expect(read.lostOutput).toBe(false);
    cursor = read.nextCursor;
    for (const chunk of read.chunks) {
      if (chunk.stream === "stdout") stdout += chunk.data;
      else stderr += chunk.data;
    }
  } while (read.status !== "exited" || read.hasMore);
  return { read, stdout, stderr };
}

it("sends complete large UTF-8 JSON once, drains both output pipes and closes input", async () => {
  const f = await fixture();
  const input =
    JSON.stringify({ content: "x".repeat(65520) + "🌏中文".repeat(250000) }) +
    "\n";
  const expected = createHash("sha256").update(input).digest("hex");
  const resource = await startPipe(
    f,
    `
    process.stdout.write('o'.repeat(20000));process.stderr.write('e'.repeat(20000));
    const hash=require('node:crypto').createHash('sha256');
    process.stdin.on('data',chunk=>hash.update(chunk));
    process.stdin.on('end',()=>process.stdout.write(hash.digest('hex')));
  `,
  );
  await expect(
    f.call("yomni.process.write", { processId: resource.processId, data: input }),
  ).rejects.toThrow();
  await expect(
    f.call("yomni.process.send-input", {
      processId: resource.processId,
      data: input,
    }),
  ).resolves.toEqual({ accepted: true });
  const result = await readToExit(f, resource);
  expect(result.stdout).toBe("o".repeat(20000) + expected);
  expect(result.stderr).toBe("e".repeat(20000));
  expect(result.read.exit?.code).toBe(0);
});

it("interrupts a blocked complete-input write when the process deadline expires", async () => {
  const f = await fixture();
  const resource = await startPipe(
    f,
    "process.stdin.pause();setInterval(()=>{},1000)",
    250,
  );
  const started = performance.now();
  await expect(
    f.call("yomni.process.send-input", {
      processId: resource.processId,
      data: "x".repeat(4 * 1024 * 1024),
    }),
  ).resolves.toEqual({ accepted: false });
  expect(performance.now() - started).toBeLessThan(3000);
  const { read } = await readToExit(f, resource);
  expect(read.exit?.reason).toBe("timeout");
});

it("cancels a blocked complete-input write without waiting for the process deadline", async () => {
  const f = await fixture();
  const resource = await startPipe(
    f,
    "process.stdin.pause();setInterval(()=>{},1000)",
  );
  const controller = new AbortController();
  const sending = f.call(
    "yomni.process.send-input",
    { processId: resource.processId, data: "x".repeat(4 * 1024 * 1024) },
    { ...f.context, signal: controller.signal },
  );
  const rejected = expect(sending).rejects.toThrow("Input cancelled");
  await new Promise((resolve) => setTimeout(resolve, 100));
  controller.abort(new Error("Input cancelled"));
  await rejected;
});

it("applies ownership and pipe-only rules to complete input", async () => {
  const f = await fixture(async () => ({ write() {}, resize() {}, stop() {} }));
  const resource = (await f.call("yomni.process.start", {
    mode: "pty",
    executable: "fake",
    cwd: f.root,
  })) as ProcessSnapshot;
  await expect(
    f.call("yomni.process.send-input", {
      processId: resource.processId,
      data: "x",
    }),
  ).rejects.toThrow("Only pipe");
  await expect(
    f.call(
      "yomni.process.send-input",
      { processId: resource.processId, data: "x" },
      f.context,
      "example.other",
    ),
  ).rejects.toThrow("unavailable");
});
it("rejects project/session/owner crossover and old IDs after disable/re-enable", async () => {
  const stop = vi.fn();
  const f = await fixture(async () => ({
    pid: 42,
    stop,
    write() {},
    resize() {},
  }));
  const resource = (await f.call("yomni.process.start", {
    mode: "pty",
    executable: "fake",
    cwd: f.root,
  })) as ProcessSnapshot;
  for (const context of [
    { ...f.context, sessionId: "other" },
    { ...f.context, projectId: "other" },
  ])
    await expect(
      f.call("yomni.process.read", { processId: resource.processId }, context),
    ).rejects.toThrow("unavailable");
  await expect(
    f.call(
      "yomni.process.read",
      { processId: resource.processId },
      f.context,
      "example.other",
    ),
  ).rejects.toThrow("unavailable");
  f.revoke();
  f.enable();
  expect(stop).toHaveBeenCalledOnce();
  await expect(
    f.call("yomni.process.read", { processId: resource.processId }),
  ).rejects.toThrow("unavailable");
});
it("rolls back an asynchronous start that resolves after revocation", async () => {
  let resolve!: (value: any) => void;
  const stop = vi.fn();
  const f = await fixture(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const pending = f.call("yomni.process.start", {
    mode: "pty",
    executable: "fake",
    cwd: f.root,
  });
  const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  f.revoke();
  f.enable();
  resolve({ stop, write() {}, resize() {} });
  await rejected;
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(await f.call("yomni.process.list", {})).toEqual([]);
});
it("actual port close reclaims once; request cancellation after commit does not kill a session PTY", async () => {
  const stop = vi.fn();
  const f = await fixture(async () => ({ stop, write() {}, resize() {} }));
  const request = new AbortController();
  const context = { ...f.context, signal: request.signal };
  const result = (await f.call(
    "yomni.process.start",
    { mode: "pty", executable: "fake", cwd: f.root },
    context,
  )) as ProcessSnapshot;
  const port = f.service.port("example.test", result.processId, context);
  request.abort();
  expect(port.snapshot().alive).toBe(true);
  expect(stop).not.toHaveBeenCalled();
  port.close?.();
  port.close?.();
  expect(stop).toHaveBeenCalledOnce();
  expect(() => port.snapshot()).toThrow("unavailable");
});
async function nativePortFixture() {
  let events!: import("../src/main/processes/process-adapter").ProcessEvents;
  const handle = { stop: vi.fn(), write: vi.fn(), resize: vi.fn(), setOutputPaused: vi.fn() };
  const f = await fixture(async (_, listeners) => {
    events = listeners;
    return handle;
  });
  const { processId } = (await f.call("yomni.process.start", {
    mode: "pty", executable: "fixture", cwd: f.root,
  })) as ProcessSnapshot;
  const port = f.service.port("example.test", processId, f.context);
  return { ...f, processId, port, handle, events };
}

it("delivers final bytes once, rejects late writes, and does not replace a real PTY exit on close", async () => {
  const f = await nativePortFixture();
  const output = vi.fn(), exit = vi.fn();
  f.port.subscribe(output, exit);
  await f.call("yomni.process.stop", { processId: f.processId });
  expect(() => f.port.write("late")).toThrow(/exited/);
  expect(() => f.port.resize(90, 20)).toThrow(/exited/);
  f.events.output("pty", "tail");
  f.events.exit(17);
  f.events.output("pty", "stale");
  f.events.exit(32);
  expect(f.port.snapshot()).toMatchObject({ raw: "tail", alive: false, exitCode: 17 });
  expect(() => f.port.write("after")).toThrow(/exited/);
  expect(f.handle.write).not.toHaveBeenCalled();
  expect(f.handle.resize).not.toHaveBeenCalled();
  f.port.close?.();
  f.port.close?.();
  expect(output).toHaveBeenCalledExactlyOnceWith({ id: f.processId, data: "tail", offset: 0 });
  expect(exit).toHaveBeenCalledExactlyOnceWith({ id: f.processId, exitCode: 17 });
  expect(f.handle.stop).toHaveBeenCalledOnce();
});

it("releases two overlapping producer holds on stop and never re-pauses the tail", async () => {
  const f = await nativePortFixture();
  const first = f.port.pauseOutput?.();
  const second = f.port.pauseOutput?.();
  first?.();
  first?.();
  expect(f.handle.setOutputPaused.mock.calls).toEqual([[true]]);
  await f.call("yomni.process.stop", { processId: f.processId });
  expect(f.handle.setOutputPaused.mock.calls).toEqual([[true], [false]]);
  expect(f.handle.setOutputPaused.mock.invocationCallOrder[1]).toBeLessThan(f.handle.stop.mock.invocationCallOrder[0]!);
  expect(f.port.pauseOutput?.()).toBeUndefined();
  second?.();
  expect(f.handle.setOutputPaused).toHaveBeenCalledTimes(2);
});

it("an obsolete panel cannot interrupt a sibling's stream, exit or cleanup", async () => {
  const f = await nativePortFixture();
  const output = vi.fn(), exit = vi.fn();
  const obsolete = () => { throw new Error("closed view"); };
  f.port.subscribe(obsolete, obsolete);
  f.port.subscribe(output, exit);
  f.events.output("pty", "one");
  f.events.output("pty", "two");
  f.events.exit(3);
  expect(output.mock.calls.map(([event]) => event.data)).toEqual(["one", "two"]);
  expect(exit).toHaveBeenCalledExactlyOnceWith({ id: f.processId, exitCode: 3 });
  f.account.abort();
  expect(exit).toHaveBeenCalledOnce();
});

it("reentrant port closure cannot issue a second exit or replay a relinquished stream", async () => {
  const f = await nativePortFixture();
  const first = vi.fn(() => f.port.close?.());
  const other = vi.fn();
  f.port.subscribe(vi.fn(), first);
  f.port.subscribe(vi.fn(), other);
  f.events.exit(0);
  expect(first).toHaveBeenCalledOnce();
  expect(other).toHaveBeenCalledExactlyOnceWith({ id: f.processId, exitCode: 0 });
  expect(f.handle.stop).not.toHaveBeenCalled();
});

it("revocation cancels pending reads before any old result can be returned", async () => {
  const f = await fixture(async () => ({ stop() {}, write() {}, resize() {} }));
  const result = (await f.call("yomni.process.start", {
    mode: "pty",
    executable: "fake",
    cwd: f.root,
  })) as ProcessSnapshot;
  const pending = f.call("yomni.process.read", {
    processId: result.processId,
    cursor: 0,
    waitMs: 1000,
  });
  const rejected = expect(pending).rejects.toThrow();
  f.account.abort();
  await rejected;
});
it("operation cancellation reclaims a real pipe and re-enable cannot recover it", async () => {
  const f = await fixture();
  const operation = new AbortController();
  const resource = (await f.call("yomni.process.start", {
    mode: "pipe",
    executable: process.execPath,
    env: globalThis.process.versions.electron
      ? { ELECTRON_RUN_AS_NODE: "1" }
      : {},
    args: ["-e", "setInterval(()=>{},1000)"],
    cwd: f.root,
  })) as ProcessSnapshot;
  f.service.bindOperation(resource.processId, operation.signal);
  operation.abort();
  await vi.waitFor(() => {
    expect(() => process.kill(resource.pid!, 0)).toThrow();
  });
  await expect(
    f.call("yomni.process.read", { processId: resource.processId }),
  ).rejects.toThrow("unavailable");
});
it("cancelling one read leaves the committed process alive and rejects the old read", async () => {
  const stop = vi.fn();
  const f = await fixture(async () => ({ stop, write() {}, resize() {} }));
  const resource = (await f.call("yomni.process.start", {
    mode: "pty",
    executable: "fake",
    cwd: f.root,
  })) as ProcessSnapshot;
  const request = new AbortController();
  const pending = f.call(
    "yomni.process.read",
    { processId: resource.processId, waitMs: 1000 },
    { ...f.context, signal: request.signal },
  );
  const rejected = expect(pending).rejects.toThrow();
  request.abort();
  await rejected;
  expect(stop).not.toHaveBeenCalled();
  expect(await f.call("yomni.process.list", {})).toHaveLength(1);
});
it("rejects an outside directory and preserves high-volume incremental pipe output", async () => {
  const f = await fixture();
  await expect(
    f.call("yomni.process.start", {
      mode: "pipe",
      executable: process.execPath,
      env: globalThis.process.versions.electron
        ? { ELECTRON_RUN_AS_NODE: "1" }
        : {},
      cwd: tmpdir(),
    }),
  ).rejects.toThrow("not authorized");
  const resource = (await f.call("yomni.process.start", {
    mode: "pipe",
    executable: process.execPath,
    env: globalThis.process.versions.electron
      ? { ELECTRON_RUN_AS_NODE: "1" }
      : {},
    args: [
      "-e",
      "process.stdout.write('x'.repeat(4300000));process.stdout.write('TAIL')",
    ],
    cwd: f.root,
  })) as ProcessSnapshot;
  let cursor = 0,
    size = 0,
    result: ProcessReadResult;
  do {
    result = (await f.call("yomni.process.read", {
      processId: resource.processId,
      cursor,
      waitMs: 1000,
      maxChars: 65536,
    })) as ProcessReadResult;
    expect(result.lostOutput).toBe(false);
    size += result.chunks.reduce((n, c) => n + c.data.length, 0);
    cursor = result.nextCursor;
  } while (result.status !== "exited" || result.hasMore);
  expect(size).toBe(4300004);
});

it("runs processes in a bound independent session and keeps project scope and session isolation", async () => {
  const stop = vi.fn();
  const start = vi.fn(async () => ({ stop, write() {}, resize() {} }));
  const f = await fixture(
    start,
    async (context) =>
      ["s", "other"].includes(context.sessionId) &&
      context.workspacePath === f.root,
  );
  const { projectId: _projectId, ...context } = f.context;
  const created = (await f.call(
    "yomni.process.start",
    { mode: "pty", executable: "fake", cwd: f.root, scope: "session" },
    context,
  )) as ProcessSnapshot;
  expect(created.binding).toEqual({ projectId: undefined, sessionId: "s" });
  expect(start).toHaveBeenCalledOnce();
  expect(await f.call("yomni.process.list", {}, context)).toHaveLength(1);
  await expect(
    f.call(
      "yomni.process.read",
      { processId: created.processId },
      { ...context, sessionId: "other" },
    ),
  ).rejects.toThrow();
  await expect(
    f.call(
      "yomni.process.start",
      { mode: "pty", executable: "fake", cwd: f.root, scope: "project" },
      context,
    ),
  ).rejects.toThrow("bound project");
  f.account.abort();
  expect(stop).toHaveBeenCalledOnce();
});

it("rejects an independent session whose workspace binding is no longer valid", async () => {
  const start = vi.fn();
  const f = await fixture(start, async () => false);
  const { projectId: _projectId, ...context } = f.context;
  await expect(
    f.call(
      "yomni.process.start",
      { mode: "pty", executable: "fake", cwd: f.root, scope: "session" },
      context,
    ),
  ).rejects.toThrow("binding changed");
  expect(start).not.toHaveBeenCalled();
});
