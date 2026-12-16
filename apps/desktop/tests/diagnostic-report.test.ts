import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import {
  mkdtemp,
  readdir,
  unlink,
  rmdir,
  writeFile,
  readFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { diagnosticError } from "@yomni/contracts";
import { PluginRuntime, ServiceRegistry } from "@yomni/plugin-host";
import { DiagnosticsClient } from "@yomni/plugin-sdk";
import { DiagnosticLog } from "../src/main/infrastructure/diagnostic-log";
import { diagnosticsSource } from "../src/main/platform/diagnostics-source";
import { observeRenderer } from "../src/main/infrastructure/renderer-diagnostics";

const dirs: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-diag-"));
  dirs.push(root);
  return new DiagnosticLog(root, "1.0.0");
}
afterEach(async () => {
  for (const path of dirs.splice(0)) {
    for (const file of await readdir(path)) await unlink(join(path, file));
    await rmdir(path);
  }
});

async function report(log: DiagnosticLog) {
  const zip = await JSZip.loadAsync(await log.archive(1));
  const raw = (
    await Promise.all(Object.values(zip.files).map((f) => f.async("text")))
  ).join("\n");
  expect(raw).not.toMatch(
    /PRIVATE|studio\.png|sk-secret|privateuser|secret-session|secret-folder/i,
  );
  return {
    system: JSON.parse(await zip.file("system.json")!.async("text")),
    report: JSON.parse(await zip.file("report.json")!.async("text")),
  };
}

it("links nested calls, stream failures and subscriptions without recording payloads or other conversations", async () => {
  const log = await fixture();
  const registry = new ServiceRegistry(
    () => true,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (e) => log.runtime(e, "1.2.3"),
  );
  const sessionId = "secret-session";
  const fault = Object.assign(
    new Error("fetch failed PRIVATE", {
      cause: Object.assign(new Error("PRIVATE"), {
        code: "ECONNREFUSED",
        syscall: "connect",
      }),
    }),
    { status: 503 },
  );
  const connect = (owner: string, provider: string) =>
    registry.handles(
      owner,
      { api: { contract: "fixture.api", apiVersion: 1 } },
      undefined,
      { api: { provider, service: provider + ".api" } },
    ).api!;
  registry.register("storage", {
    "storage.api": {
      contract: "fixture.api",
      apiVersion: 1,
      methods: {
        read: { call: async () => "PRIVATE" },
        open: {
          call: async () => {
            throw fault;
          },
        },
        tokens: {
          call: async () => null,
          async *stream() {
            yield "PRIVATE";
            throw fault;
          },
        },
      },
      events: {
        changed: {
          subscribe: () => {
            throw fault;
          },
        },
      },
    },
  });
  const child = connect("worker", "storage");
  registry.register("worker", {
    "worker.api": {
      contract: "fixture.api",
      apiVersion: 1,
      methods: {
        run: { call: async () => child.call("open", { file: "studio.png" }) },
      },
    },
  });
  const parent = connect("caller", "worker");
  await child.call("read", {}, { sessionId: "other" });
  await child.call("read", {}, { sessionId });
  await expect(parent.call("run", "sk-secret", { sessionId })).rejects.toBe(
    fault,
  );
  const stream = child.stream("tokens", {}, { sessionId });
  expect((await stream.next()).value).toBe("PRIVATE");
  await expect(stream.next()).rejects.toBe(fault);
  await expect(async () =>
    child.subscribe("changed", { sessionId }).next(),
  ).rejects.toBe(fault);
  const { report: data, system } = await report(log);
  const rows = data.timeline;
  expect(data.errors).toBe(4);
  expect(rows).toHaveLength(5);
  expect(new Set(rows.map((x: any) => x.trace)).size).toBe(1);
  expect(rows[0].trace).toMatch(/^[0-9a-f]{16}$/);
  expect(rows[0].method).toBe("read");
  expect(rows[1]).toMatchObject({
    operation: "service.call",
    source: "worker",
    provider: "storage",
    version: "1.2.3",
    contract: "fixture.api",
    method: "open",
    status: 503,
    reason: "network",
    syscall: "connect",
    causes: ["ECONNREFUSED"],
    parent: rows[2].span,
  });
  expect(rows[3].operation).toBe("service.stream");
  expect(rows[4].operation).toBe("service.subscribe");
  expect(system.resources.memoryTotalMB).toBeGreaterThan(0);
  expect(rows[1].resources.mainRssMB).toBeGreaterThan(0);
  expect(system.count).toBe(5);
  await log.clear();
  expect((await report(log)).report.timeline).toEqual([]);
});

it("identifies activation and dependency failures from actual runtime transitions", async () => {
  const log = await fixture();
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
    undefined,
    undefined,
    (event) => log.runtime(event),
  );
  for (const id of ["fixture.missing", "fixture.broken"]) {
    runtime.add({
      manifest: {
        apiVersion: 1,
        id,
        name: id,
        version: "1.0.0",
        permissions: [],
        main: "index.cjs",
        declarations: {},
        ...(id === "fixture.missing"
          ? { dependencies: [{ id: "fixture.absent", version: "1.0.0" }] }
          : {}),
      },
      load: async () => ({
        activate: async () => {
          throw new TypeError("PRIVATE");
        },
      }),
    });
  }
  await runtime.reconcile(new Set(["fixture.missing", "fixture.broken"]));
  const { report: data } = await report(log);
  expect(data.timeline).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: "fixture.missing",
        operation: "plugin.dependency",
        code: "MISSING_PLUGIN",
      }),
      expect.objectContaining({
        source: "fixture.broken",
        operation: "plugin.activate",
        code: "TypeError",
      }),
    ]),
  );
  await runtime.close();
});

it("associates SDK and run events through a host-derived trace and filters again on export", async () => {
  const log = await fixture();
  const module = await diagnosticsSource(log, {
    open: async () => {},
    save: async () => ({ saved: false }),
  }).load();
  const services = (await module.activate({} as never))!.services!;
  const client = new DiagnosticsClient({
    call: async (method, input, scope) =>
      services["yomni.diagnostics.events"]!.methods![method]!.call(input, {
        caller: "sample",
        ...scope,
      } as never),
  });
  for (const id of ["secret-session", "secret-session", "other"]) {
    await client.failure(
      "sample.failure",
      Object.assign(new Error("PRIVATE"), { code: "ENOSPC", syscall: "write" }),
      2,
      id,
    );
  }
  const path = join(log.root, (await readdir(log.root))[0]!);
  const rows = (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(rows[0].trace).toMatch(/^[0-9a-f]{16}$/);
  expect(rows[0].trace).toBe(rows[1].trace);
  expect(rows[0].trace).not.toBe(rows[2].trace);
  rows[0] = {
    ...rows[0],
    reason: "PRIVATE",
    message: "PRIVATE",
    rpcCode: "PRIVATE",
    causes: ["PRIVATE"],
    syscall: "PRIVATE",
    resources: { private: "sk-secret" },
    provider: "sk-secret",
  };
  await writeFile(path, rows.map((x) => JSON.stringify(x)).join("\n"));
  const result = await report(log);
  expect(result.report.timeline[0].causes).toEqual(["Other"]);
  expect(result.report.timeline[1]).toMatchObject({
    code: "ENOSPC",
    syscall: "write",
    attempt: 2,
  });
});

it("correlates a failed save with a terminal refusal without exporting the IPC message or ticket", async () => {
  const log = await fixture();
  const client = new DiagnosticsClient({
    call: async (_, input, scope) =>
      log.record("chat", input as never, scope?.sessionId),
  });
  await log.record(
    "runs",
    { operation: "run.save.result.image", level: "error", code: "ENOSPC" },
    "secret-session",
  );
  await client.failure(
    "terminal.handoff.panel",
    new Error(
      "Error invoking remote method 'plugins:host-panel-open': Error: TERMINAL_PENDING: PRIVATE",
    ),
    1,
    "secret-session",
  );
  const { report: data } = await report(log);
  expect(data.timeline[1]).toMatchObject({
    operation: "terminal.handoff.panel",
    code: "TERMINAL_PENDING",
    trace: data.timeline[0].trace,
  });
  expect(data.timeline[1].trace).toMatch(/^[0-9a-f]{16}$/);
});

it("exports bounded memory events when the log directory cannot be used", async () => {
  const log = await fixture();
  const path = join(log.root, "file");
  await writeFile(path, "PRIVATE");
  const blocked = new DiagnosticLog(path, "fixture");
  for (let i = 0; i < 102; i++)
    await blocked.failure("sample", "write", new Error("PRIVATE"));
  expect((await blocked.summary()).dropped).toBe(102);
  const { system, report: data } = await report(blocked);
  expect(system).toMatchObject({
    memoryEvents: 100,
    scanFailed: true,
    logFailures: [
      {
        operation: "log.write",
        code: expect.stringMatching(/^(EEXIST|ENOTDIR|EPERM)$/),
      },
      {
        operation: "log.scan",
        code: expect.stringMatching(/^(EEXIST|ENOTDIR|EPERM)$/),
      },
    ],
    dropped: 102,
    count: 100,
  });
  expect(data.errors).toBe(100);
});

it("keeps old v1 recorders working and drops raw errors before transport", async () => {
  const call = vi.fn(async (_method: string, input: any) => {
    if (input.causes) throw new Error("strict old host");
  });
  const client = new DiagnosticsClient({ call });
  await client.failure(
    "test.failure",
    new Error("PRIVATE", { cause: new TypeError("PRIVATE") }),
  );
  expect(call).toHaveBeenCalledTimes(2);
  expect(call.mock.calls[1]![1]).not.toHaveProperty("causes");
  expect(JSON.stringify(call.mock.calls)).not.toContain("PRIVATE");
});

it("pairs a browser layout warning across channels without losing repeats, other windows or exceptions", async () => {
  const log = await fixture();
  const observe = () => {
    const contents = Object.assign(new EventEmitter(), {
      ipc: new EventEmitter(),
      mainFrame: {},
    });
    observeRenderer(contents as never, log, () => ({
      owner: "example.panel",
      component: "plugin",
    }));
    const message =
      "ResizeObserver loop completed with undelivered notifications.";
    return {
      ipc: () =>
        contents.ipc.emit(
          "yomni.diagnostic.renderer",
          { senderFrame: contents.mainFrame },
          { operation: "renderer.error", ...diagnosticError(message) },
        ),
      console: (input = message, lineNumber = 0) =>
        contents.emit("console-message", {
          level: "error",
          message: input,
          lineNumber,
        }),
      navigate: () => contents.emit("did-start-navigation"),
    };
  };
  const a = observe();
  const b = observe();
  a.ipc();
  a.console();
  a.console();
  a.ipc();
  a.ipc();
  b.console();
  a.navigate();
  a.console();
  a.console("ResizeObserver loop limit exceeded");
  a.console("TypeError: ResizeObserver loop limit exceeded PRIVATE", 47);
  a.console(
    "ResizeObserver loop completed with undelivered notifications.",
    13,
  );
  const { report: data } = await report(log);
  expect(data.warnings).toBe(6);
  expect(data.errors).toBe(2);
  for (const row of data.timeline.slice(0, 6))
    expect(row).toMatchObject({
      source: "example.panel",
      operation: "renderer.resize",
      level: "warn",
      reason: "resize-observer-loop",
    });
  expect(data.timeline[6]).toMatchObject({
    operation: "renderer.console",
    code: "TypeError",
    frames: ["47:0"],
  });
  expect(data.timeline[7]).toMatchObject({
    operation: "renderer.console",
    frames: ["13:0"],
  });
});

it("attributes renderer failures without accepting supplied owners or script URLs", async () => {
  const log = await fixture();
  const contents = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(),
    mainFrame: {},
  });
  observeRenderer(contents as never, log, () => ({
    owner: "example.panel",
    component: "plugin",
  }));
  contents.ipc.emit(
    "yomni.diagnostic.renderer",
    { senderFrame: {} },
    { operation: "renderer.error", code: "PRIVATE" },
  );
  contents.ipc.emit(
    "yomni.diagnostic.renderer",
    { senderFrame: contents.mainFrame },
    {
      operation: "renderer.rejection",
      source: "PRIVATE",
      code: "RangeError",
      frames: ["41:7", "PRIVATE"],
      message: "PRIVATE",
    },
  );
  contents.emit("console-message", {
    level: "error",
    message: "TypeError: Cannot read properties of null (reading 'PRIVATE')",
    lineNumber: 24,
    sourceId: "file:///privateuser/PRIVATE",
  });
  contents.emit("did-fail-load", {}, -3, "aborted", "PRIVATE", true);
  contents.emit("preload-error", {}, "PRIVATE", new Error("PRIVATE"));
  const { report: data } = await report(log);
  expect(data.timeline).toHaveLength(3);
  expect(data.timeline[0]).toMatchObject({
    source: "example.panel",
    code: "RangeError",
    frames: ["41:7"],
  });
  expect(data.timeline[1]).toMatchObject({
    reason: "null-property",
    code: "TypeError",
    frames: ["24:0"],
  });
  expect(data.timeline[2].operation).toBe("renderer.preload");
});

it("does not associate an unrelated service call with an unscoped error, and exports only inventory facts", async () => {
  const log = await fixture();
  log.runtime({
    kind: "call",
    owner: "worker",
    provider: "example.panel",
    contract: "fixture.read",
    method: "read",
    sessionId: "secret-session",
    span: 1,
    durationMs: 10,
  });
  await log.failure("desktop", "renderer.console", new Error("PRIVATE"));
  const zip = await JSZip.loadAsync(
    await log.archive(1, () => ({
      plugins: [
        {
          manifest: { id: "fixture.panel", version: "1.2.3", name: "PRIVATE" },
          enabled: true,
          effectiveEnabled: false,
          pendingGrant: false,
          issues: ["PRIVATE"],
          error: "PRIVATE",
        },
      ],
      processes: [
        { type: "Renderer", memory: { workingSetSize: 2048 }, name: "PRIVATE" },
      ],
    })),
  );
  const raw = await zip.file("system.json")!.async("text");
  expect(raw).not.toContain("PRIVATE");
  expect(JSON.parse(raw).atExport).toMatchObject({
    processes: { Renderer: { count: 1, workingSetMB: 2 } },
    plugins: [
      { id: "fixture.panel", version: "1.2.3", issues: 1, error: true },
    ],
  });
  expect(
    JSON.parse(await zip.file("report.json")!.async("text")).timeline,
  ).toHaveLength(1);
});

it("does not report caller cancellation or calls to diagnostics itself", async () => {
  const log = await fixture();
  log.verbose = true;
  const event = {
    kind: "call" as const,
    owner: "worker",
    provider: "example",
    contract: "fixture.call",
    method: "read",
    span: 1,
    durationMs: 1,
  };
  log.runtime({ ...event, error: { code: "CANCELLED" } });
  log.runtime({ ...event, contract: "yomni.platform.diagnostics" });
  expect((await report(log)).system.count).toBe(0);
});

it("keeps distinct RPC refusals and process exits separate in the exported session timeline", async () => {
  const log = await fixture();
  const module = await diagnosticsSource(log, {
    open: async () => {},
    save: async () => ({ saved: false }),
  }).load();
  const services = (await module.activate({} as never))!.services!;
  const client = new DiagnosticsClient({
    call: async (method, input, scope) =>
      services["yomni.diagnostics.events"]!.methods![method]!.call(input, {
        caller: "sample", ...scope,
      } as never),
  });
  const base = { operation: "cli.codex.initialize", level: "error" as const, code: "CLI_SESSION_OPEN_FAILED" };
  for (const rpcCode of [-32603, -32602, -32603]) {
    await client.record({ ...base, rpcCode, causes: ["RpcRequestError"] }, "secret-session");
  }
  await client.record({ ...base, code: "CLI_SESSION_DISCONNECTED", exitCode: 23 }, "secret-session");
  const { report: data } = await report(log);
  expect(data.errors).toBe(4);
  expect(data.groups).toHaveLength(3);
  expect(data.timeline.map((row: { rpcCode?: number }) => row.rpcCode)).toEqual([-32603, -32602, -32603, undefined]);
  expect(data.timeline[0]).toMatchObject({ ...base, causes: ["RpcRequestError"] });
  expect(data.timeline[3]).toMatchObject({ code: "CLI_SESSION_DISCONNECTED", exitCode: 23, trace: data.timeline[0].trace });
  expect(data.timeline[0].trace).toMatch(/^[0-9a-f]{16}$/);
});
