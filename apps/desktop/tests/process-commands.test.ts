import { afterEach, expect, it, vi } from "vitest";
vi.mock("node-pty", () => ({ spawn: vi.fn() }));
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../../../packages/plugin-host/src/permission-registry";
import { ProcessCommandService } from "../src/main/processes/process-command-service";
import type { ProcessReadResult, ProcessSnapshot } from "@anypal/contracts";
import { requiredHostCapabilities } from "@anypal/contracts";
import { parsePluginManifest } from "@anypal/plugin-host";
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
});
async function fixture(
  start?: ConstructorParameters<typeof ProcessCommandService>[2],
  bindingValid?: ConstructorParameters<typeof ProcessCommandService>[3],
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pal-process-")));
  let enabled = true,
    scope = new AbortController();
  const account = new AbortController();
  const commands = new CommandRegistry(
    () => enabled,
    () => ["pal.process.spawn"],
    () => scope.signal,
  );
  const runtime = {
    commands,
    permissions: new PermissionRegistry(),
    scopeSignal: () => scope.signal,
  };
  const service = new ProcessCommandService(
    runtime as never,
    () => account.signal,
    start,
    bindingValid,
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
    ctx = context,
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
it("registers reserved commands and derives process permission from consumed declarations", async () => {
  const f = await fixture();
  expect(() =>
    f.commands.register("pal.process", [], f.account.signal),
  ).toThrow("reserved");
  expect(await f.call("pal.process.list", {})).toEqual([]);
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
          { id: "pal.process.start", reason: "Run approved programs" },
        ],
      },
    },
  });
  expect(manifest.permissions).toContain("pal.process.spawn");
  expect(
    requiredHostCapabilities(manifest)["pal.plugin.process.commands"],
  ).toBe(1);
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
  const pending = f.call("pal.process.start", {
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
  const process = (await f.call("pal.process.start", {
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
    result = (await f.call("pal.process.read", {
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
  const process = (await f.call("pal.process.start", {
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
  await f.call("pal.process.write", {
    processId: process.processId,
    data: '{"event":"beforePrompt"}',
  });
  await f.call("pal.process.close-stdin", { processId: process.processId });
  let cursor = 0,
    output = "",
    read: ProcessReadResult;
  do {
    read = (await f.call("pal.process.read", {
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
it("rejects project/session/owner crossover and old IDs after disable/re-enable", async () => {
  const stop = vi.fn();
  const f = await fixture(async () => ({
    pid: 42,
    stop,
    write() {},
    resize() {},
  }));
  const resource = (await f.call("pal.process.start", {
    mode: "pty",
    executable: "fake",
    cwd: f.root,
  })) as ProcessSnapshot;
  for (const context of [
    { ...f.context, sessionId: "other" },
    { ...f.context, projectId: "other" },
  ])
    await expect(
      f.call("pal.process.read", { processId: resource.processId }, context),
    ).rejects.toThrow("unavailable");
  await expect(
    f.call(
      "pal.process.read",
      { processId: resource.processId },
      f.context,
      "example.other",
    ),
  ).rejects.toThrow("unavailable");
  f.revoke();
  f.enable();
  expect(stop).toHaveBeenCalledOnce();
  await expect(
    f.call("pal.process.read", { processId: resource.processId }),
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
  const pending = f.call("pal.process.start", {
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
  expect(await f.call("pal.process.list", {})).toEqual([]);
});
it("actual port close reclaims once; request cancellation after commit does not kill a session PTY", async () => {
  const stop = vi.fn();
  const f = await fixture(async () => ({ stop, write() {}, resize() {} }));
  const request = new AbortController();
  const context = { ...f.context, signal: request.signal };
  const result = (await f.call(
    "pal.process.start",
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
it("revocation cancels pending reads before any old result can be returned", async () => {
  const f = await fixture(async () => ({ stop() {}, write() {}, resize() {} }));
  const result = (await f.call("pal.process.start", {
    mode: "pty",
    executable: "fake",
    cwd: f.root,
  })) as ProcessSnapshot;
  const pending = f.call("pal.process.read", {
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
  const resource = (await f.call("pal.process.start", {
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
    f.call("pal.process.read", { processId: resource.processId }),
  ).rejects.toThrow("unavailable");
});
it("cancelling one read leaves the committed process alive and rejects the old read", async () => {
  const stop = vi.fn();
  const f = await fixture(async () => ({ stop, write() {}, resize() {} }));
  const resource = (await f.call("pal.process.start", {
    mode: "pty",
    executable: "fake",
    cwd: f.root,
  })) as ProcessSnapshot;
  const request = new AbortController();
  const pending = f.call(
    "pal.process.read",
    { processId: resource.processId, waitMs: 1000 },
    { ...f.context, signal: request.signal },
  );
  const rejected = expect(pending).rejects.toThrow();
  request.abort();
  await rejected;
  expect(stop).not.toHaveBeenCalled();
  expect(await f.call("pal.process.list", {})).toHaveLength(1);
});
it("rejects an outside directory and preserves high-volume incremental pipe output", async () => {
  const f = await fixture();
  await expect(
    f.call("pal.process.start", {
      mode: "pipe",
      executable: process.execPath,
      env: globalThis.process.versions.electron
        ? { ELECTRON_RUN_AS_NODE: "1" }
        : {},
      cwd: tmpdir(),
    }),
  ).rejects.toThrow("not authorized");
  const resource = (await f.call("pal.process.start", {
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
    result = (await f.call("pal.process.read", {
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
