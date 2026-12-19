import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ToolRegistry } from "@yomni/tool-runtime";
import { ToolPreferences } from "../src/preferences";
import { ToolApprovals } from "../src/approvals";

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture(shipped = false) {
  const root = await mkdtemp(join(tmpdir(), "tool-owner-approvals-"));
  roots.push(root);
  const path = join(root, "tools.json");
  const preferences = new ToolPreferences(path);
  await preferences.initialize();
  const registry = new ToolRegistry();
  const write = {
    definition: {
      id: "write",
      title: "Write",
      description: "Write a note",
      inputSchema: { type: "object" },
      requiredPermissions: ["yomni.fs.write"],
    },
    execute: async () => ({}),
  };
  registry.register("fixture.writer", write);
  registry.register("fixture.reader", {
    definition: {
      ...write.definition,
      id: "read",
      requiredPermissions: ["yomni.fs.read"],
    },
    execute: async () => ({}),
  });
  const create = (store = preferences) =>
    new ToolApprovals(
      store,
      () => registry,
      () => "",
      () => "fixture.runner",
      () => {},
      (permission) => permission === "yomni.fs.read",
      (owner) => shipped && ["fixture.web", "fixture.reader"].includes(owner),
    );
  const approvals = create();
  const controller = new AbortController();
  const context = {
    projectId: "project",
    sessionId: "session",
    runId: "run",
    signal: controller.signal,
  };
  const call = { id: "call", name: "write", input: {} };
  const decide = async (
    allow: boolean,
    remember = false,
    service = approvals,
  ) => service.resolve(service.snapshot().pending[0]!.id, allow, remember);
  return {
    root,
    path,
    preferences,
    registry,
    create,
    approvals,
    controller,
    context,
    call,
    decide,
  };
}

it("publishes inbox changes on request, decision and cancellation, independently of preferences", async () => {
  const f = await fixture();
  const counts: number[] = [];
  const unsubscribe = f.approvals.subscribeRequests(() => {
    counts.push(f.approvals.requests().length);
  });
  await f.approvals.mode("ask");
  expect(counts).toEqual([]);
  const first = f.approvals.request(f.call, f.context);
  await f.decide(false);
  expect(await first).toBe(false);
  const second = f.approvals.request(f.call, f.context);
  f.controller.abort();
  expect(await second).toBe(false);
  expect(counts).toEqual([1, 0, 1, 0]);
  unsubscribe();
  const last = f.approvals.request(f.call, {
    ...f.context,
    signal: new AbortController().signal,
  });
  f.approvals.close();
  expect(await last).toBe(false);
  expect(counts).toEqual([1, 0, 1, 0]);
});

it("only reports pending approvals for the exact project, conversation and run", async () => {
  const f = await fixture();
  const decision = f.approvals.request(f.call, f.context);
  expect(f.approvals.snapshot(f.context).pending).toHaveLength(1);
  for (const key of ["projectId", "sessionId", "runId"] as const)
    expect(
      f.approvals.snapshot({ ...f.context, [key]: "unrelated" }).pending,
    ).toHaveLength(0);
  await f.decide(true);
  expect(await decision).toBe(true);
  expect(f.approvals.snapshot(f.context).pending).toHaveLength(0);
});

it("distinguishes refusal from timeout and removes the pending request", async () => {
  const f = await fixture();
  vi.useFakeTimers();
  const refused = f.approvals.request(f.call, f.context);
  await f.decide(false);
  expect(await refused).toBe(false);
  const timed = f.approvals.request(f.call, f.context);
  const rejection = expect(timed).rejects.toThrow("APPROVAL_TIMEOUT");
  await vi.advanceTimersByTimeAsync(120000);
  await rejection;
  expect(f.approvals.snapshot().pending).toEqual([]);
});

it("requires explicit approval for new content versions even in full mode", async () => {
  const f = await fixture();
  const first = "1".repeat(64);
  const next = "2".repeat(64);
  await f.approvals.mode("full");
  const pending = f.approvals.request(f.call, f.context, {
    approvalVersion: first,
  });
  expect(f.approvals.snapshot().pending[0]).toMatchObject({
    rememberVersion: true,
    rememberScope: "project",
  });
  await f.approvals.mode("smart");
  expect(f.approvals.snapshot().pending).toHaveLength(1);
  await f.decide(true, true);
  expect(await pending).toBe(true);
  expect(
    await f.approvals.request(
      f.call,
      { ...f.context, sessionId: "later" },
      { approvalVersion: first },
    ),
  ).toBe(true);
  const newVersion = f.approvals.request(f.call, f.context, {
    approvalVersion: next,
  });
  expect(f.approvals.snapshot().pending).toHaveLength(1);
  await f.decide(false);
  expect(await newVersion).toBe(false);
  const other = f.approvals.request(
    f.call,
    { ...f.context, projectId: "other" },
    { approvalVersion: first },
  );
  expect(f.approvals.snapshot().pending).toHaveLength(1);
  f.controller.abort();
  expect(await other).toBe(false);
});

it("Inbox decisions validate the original conversation and run and never remember approval", async () => {
  const f = await fixture();
  const pending = f.approvals.request(f.call, f.context);
  const item = f.approvals.requests()[0]!;
  const response = {
    id: item.input.request.id,
    runId: f.context.runId,
    value: true,
  };
  await expect(
    f.approvals.respondRequest(response, {
      ...f.context,
      sessionId: "other",
    } as never),
  ).rejects.toThrow("pending");
  await expect(
    f.approvals.respondRequest(
      { ...response, runId: "old-run" },
      f.context as never,
    ),
  ).rejects.toThrow("pending");
  expect(f.approvals.requests()).toHaveLength(1);
  await f.approvals.respondRequest(response, f.context as never);
  expect(await pending).toBe(true);
  expect(f.approvals.snapshot().remembered).toEqual([]);
  await expect(
    f.approvals.respondRequest(response, f.context as never),
  ).rejects.toThrow("pending");
});

it("requires a fresh one-time decision for a reopened approval even in full mode", async () => {
  const f = await fixture();
  await f.approvals.mode("full");
  await expect(
    f.approvals.request(f.call, f.context, {
      reopening: true,
      park: async () => undefined,
    }),
  ).rejects.toThrow("pending action changed");
  let claimed = false;
  const pending = f.approvals.request(f.call, f.context, {
    reopening: true,
    park: async () => ({
      id: "restored-approval",
      decide: async () => {
        if (claimed) throw new Error("Decision already claimed");
        claimed = true;
      },
    }),
  });
  await vi.waitFor(() =>
    expect(f.approvals.snapshot().pending[0]?.id).toBe("restored-approval"),
  );
  expect(f.approvals.snapshot().pending[0]?.rememberScope).toBeUndefined();
  await f.approvals.mode("smart");
  await f.approvals.mode("full");
  expect(f.approvals.snapshot().pending).toHaveLength(1);
  await expect(
    f.approvals.resolve("restored-approval", true, true),
  ).rejects.toThrow("cannot be remembered");
  const settled = await Promise.allSettled([
    f.approvals.resolve("restored-approval", true, false),
    f.approvals.respondRequest(
      { id: "restored-approval", runId: f.context.runId, value: false },
      f.context as never,
    ),
  ]);
  expect(settled.map((result) => result.status)).toEqual([
    "fulfilled",
    "rejected",
  ]);
  await expect(pending).resolves.toBe(true);
});

it("persists the approval mode and keeps unknown or writing actions pending in smart mode", async () => {
  const f = await fixture();
  expect(f.preferences.mode).toBe("ask");
  await f.approvals.mode("smart");
  expect(
    await f.approvals.request({ ...f.call, name: "read" }, f.context),
  ).toBe(true);
  for (const name of ["write", "unknown"]) {
    const request = f.approvals.request({ ...f.call, name }, f.context);
    expect(f.approvals.snapshot().pending).toHaveLength(1);
    await f.decide(false);
    expect(await request).toBe(false);
  }
  await f.approvals.mode("full");
  expect(await f.approvals.request(f.call, f.context)).toBe(true);
  const reloaded = new ToolPreferences(f.path);
  await reloaded.initialize();
  expect(reloaded.mode).toBe("full");
  expect(() => reloaded.setMode("invalid" as never)).toThrow(
    "valid approval mode",
  );
});

it("keeps fixed session approvals independent of changes to the global mode", async () => {
  const f = await fixture();
  const fixed = f.approvals.request(f.call, f.context, { fixedMode: "ask" });
  await f.approvals.mode("full");
  expect(f.approvals.snapshot().mode).toBe("full");
  expect(f.approvals.snapshot().pending).toHaveLength(1);
  expect(
    await f.approvals.request(f.call, { ...f.context, sessionId: "regular" }),
  ).toBe(true);
  await f.decide(false);
  expect(await fixed).toBe(false);
});

it("persists remembered approvals for one project and revokes them through the owner", async () => {
  const f = await fixture();
  await f.approvals.mode("smart");
  const request = f.approvals.request(f.call, f.context);
  await f.decide(true, true);
  expect(await request).toBe(true);
  const reloaded = new ToolPreferences(f.path);
  await reloaded.initialize();
  const approvals = f.create(reloaded);
  expect(
    await approvals.request(f.call, { ...f.context, sessionId: "another" }),
  ).toBe(true);
  expect(approvals.snapshot().remembered[0]).toMatchObject({
    scope: "project",
    scopeId: "project",
  });
  const other = approvals.request(f.call, { ...f.context, projectId: "other" });
  expect(approvals.snapshot().pending).toHaveLength(1);
  await f.decide(false, false, approvals);
  expect(await other).toBe(false);
  await approvals.revoke(approvals.snapshot().remembered[0]!.id);
  expect(approvals.snapshot().remembered).toEqual([]);
  const revoked = approvals.request(f.call, f.context);
  expect(approvals.snapshot().pending).toHaveLength(1);
  approvals.close();
  expect(await revoked).toBe(false);
});

it("ask honors an explicit matching grant, while one-time approval leaves no stored decision", async () => {
  const f = await fixture();
  const oneTime = f.approvals.request(f.call, f.context);
  await f.decide(true);
  expect(await oneTime).toBe(true);
  expect(f.approvals.snapshot().remembered).toEqual([]);
  const remembered = f.approvals.request(f.call, f.context);
  await f.decide(true, true);
  expect(await remembered).toBe(true);
  const again = f.approvals.request(f.call, f.context);
  expect(f.approvals.snapshot().pending).toHaveLength(0);
  expect(await again).toBe(true);
});

it("keeps projectless remembered decisions in their conversation and releases cancelled requests", async () => {
  const f = await fixture();
  await f.approvals.mode("smart");
  const { projectId: _project, ...context } = f.context;
  const request = f.approvals.request(f.call, context);
  await f.decide(true, true);
  expect(await request).toBe(true);
  expect(f.approvals.snapshot().remembered[0]).toMatchObject({
    scope: "session",
    scopeId: "session",
  });
  const other = f.approvals.request(f.call, { ...context, sessionId: "other" });
  expect(f.approvals.snapshot().pending).toHaveLength(1);
  f.controller.abort();
  expect(await other).toBe(false);
  await expect(f.approvals.resolve("unknown", true, true)).rejects.toThrow(
    "no longer pending",
  );
});

it("confines project edits to validated targets, including copies, with no global escalation", async () => {
  const f = await fixture(),
    root = join(f.root, "app");
  const context = { ...f.context, workspacePath: root };
  await f.approvals.project("project", "edit");
  const reloaded = new ToolPreferences(f.path);
  await reloaded.initialize();
  expect(reloaded.access("project")).toBe("edit");
  expect(reloaded.effectiveMode("another")).toBe("ask");
  const file = join(root, "index.ts");
  const call = { ...f.call, approvalPreview: { approvalTargets: [file] } };
  expect(await f.approvals.request(call, context)).toBe(true);
  for (const targets of [
    [],
    [join(root, ".env")],
    [join(f.root, "app-other", "index.ts")],
    [file, join(f.root, "external.ts")],
  ]) {
    const request = f.approvals.request(
      { ...call, approvalPreview: { approvalTargets: targets } },
      context,
    );
    expect(f.approvals.snapshot().pending[0]?.rememberKind).toBe("exact");
    await f.decide(false);
    expect(await request).toBe(false);
  }
  await f.approvals.project("project", "review");
  const pending = f.approvals.request(call, context);
  await f.approvals.mode("full");
  expect(f.approvals.snapshot().pending).toHaveLength(1);
  await f.decide(true, true);
  expect(await pending).toBe(true);
  expect(
    await f.approvals.request(
      {
        ...call,
        approvalPreview: { approvalTargets: [join(root, "other.ts")] },
      },
      context,
    ),
  ).toBe(true);
  const outside = f.approvals.request(
    {
      ...call,
      approvalPreview: { approvalTargets: [join(f.root, "other.ts")] },
    },
    context,
  );
  await f.decide(false);
  expect(await outside).toBe(false);
});
it("limits saved commands to their execution directory and arguments", async () => {
  const f = await fixture();
  f.registry.register("fixture.terminal", {
    definition: {
      id: "shell",
      title: "Shell",
      description: "Run",
      requiredPermissions: ["yomni.process.spawn"],
      inputSchema: { type: "object" },
    },
    execute: async () => ({}),
  });
  const cmd = (command: string, cwd: string) => ({
    ...f.call,
    name: "shell",
    input: { command },
    approvalPreview: { command, cwd },
  });
  const request = f.approvals.request(cmd("npm test", "app"), f.context);
  await f.decide(true, true);
  await request;
  expect(await f.approvals.request(cmd("npm test", "app"), f.context)).toBe(
    true,
  );
  for (const next of [cmd("npm run build", "app"), cmd("npm test", "other")]) {
    const check = f.approvals.request(next, f.context);
    await f.decide(false);
    expect(await check).toBe(false);
  }
});
it("remembers a web origin without extending it to other hosts, schemes or ports", async () => {
  const f = await fixture();
  f.registry.register("fixture.web", {
    definition: {
      id: "fetch",
      title: "Fetch",
      description: "Fetch",
      presentation: { kind: "web" },
      requiredPermissions: ["yomni.network.fetch"],
      inputSchema: { type: "object" },
    },
    execute: async () => ({}),
  });
  const fetch = (url: string) =>
    f.approvals.request(
      { ...f.call, name: "fetch", input: { url } },
      f.context,
    );
  const first = fetch("https://example.test/start");
  await f.decide(true, true);
  await first;
  expect(await fetch("https://example.test/next")).toBe(true);
  for (const url of [
    "http://example.test",
    "https://example.test:4000",
    "https://sub.example.test",
  ]) {
    const next = fetch(url);
    await f.decide(false);
    expect(await next).toBe(false);
  }
});

function registerReader(f: Awaited<ReturnType<typeof fixture>>, extra: string[] = []) {
  for (const kind of ["search", "page"] as const)
    f.registry.register("fixture.web", {
      definition: {
        id: kind,
        title: kind,
        description: "Read public web content",
        inputSchema: { type: "object" },
        publicWebRead: kind,
        concurrency: "independent-read",
        requiredPermissions: ["yomni.network.fetch", "yomni.process.spawn", "yomni.network-proxy.read", ...extra],
      },
      execute: async () => ({}),
    });
}

it("lets the bundled public reader search and read different sites without a stored grant", async () => {
  const f = await fixture(true);
  registerReader(f);
  for (const mode of [undefined, "review", "edit"] as const) {
    if (mode) await f.approvals.project("project", mode);
    for (const call of [
      { name: "search", input: { query: "latest news", maxResults: 10 } },
      { name: "page", input: { url: "https://example.org/news", maxChars: 6000 } },
      { name: "page", input: { url: "https://example.com/" } },
    ]) {
      const pending = f.approvals.request({ ...f.call, ...call }, f.context);
      expect(f.approvals.snapshot().pending).toHaveLength(0);
      expect(await pending).toBe(true);
    }
  }
  expect(f.approvals.snapshot().remembered).toHaveLength(0);
});

it("keeps explicit approvals and rejects lookalike tools or non-public read inputs from the automatic path", async () => {
  const url = "https://example.org/";
  for (const [shipped, extra, input, options] of [
    [false, [], { url }, {}],
    [true, ["yomni.fs.write"], { url }, {}],
    [true, [], { url, method: "POST" }, {}],
    [true, [], { url: "http://127.0.0.1/" }, {}],
    [true, [], { url: "https://user@example.org" }, {}],
    [true, [], { url }, { external: true }],
    [true, [], { url }, { fixedMode: "ask" }],
    [true, [], { url }, { approvalVersion: "0".repeat(64) }],
  ] as const) {
    const f = await fixture(shipped);
    registerReader(f, [...extra]);
    const pending = f.approvals.request({ ...f.call, name: "page", input }, f.context, options);
    expect(f.approvals.snapshot().pending).toHaveLength(1);
    await f.decide(false);
    expect(await pending).toBe(false);
  }
});

it("allows read capabilities in ask mode but still honors explicit reviews", async () => {
  const f = await fixture(true);
  const read = { ...f.call, name: "read" };
  await expect(f.approvals.request(read, f.context)).resolves.toBe(true);
  for (const options of [{ external: true }, { fixedMode: "ask" as const }]) {
    const pending = f.approvals.request(read, f.context, options);
    expect(f.approvals.snapshot().pending).toHaveLength(1);
    await f.decide(false);
    await expect(pending).resolves.toBe(false);
  }
});

it("matches only verified read operations, including action-specific browser tools", async () => {
  for (const shipped of [true, false]) {
    const f = await fixture(shipped);
    for (const [id, rule] of [["navigate", true], ["inspect", ["snapshot", "ax"]]] as const) {
      f.registry.register("fixture.web", {
        definition: {
          id, title: id, description: id, inputSchema: { type: "object" },
          approvalReadOnly: rule,
          workspaceEffects: "input",
          requiredPermissions: ["yomni.browser.control", "yomni.network.fetch"],
        },
        hasWorkspaceEffects: () => false,
        execute: async () => ({}),
      });
    }
    for (const [name, input, read] of [
      ["navigate", { url: "https://example.org/" }, true],
      ["inspect", { action: "snapshot" }, true],
      ["inspect", { action: "cookieDelete" }, false],
      ["inspect", { action: "cookies", showValues: true }, false],
      ["inspect", {}, false],
      ["write", {}, false],
    ] as const) {
      const pending = f.approvals.request({ ...f.call, name, input }, f.context);
      const automatic = shipped && read;
      expect(f.approvals.snapshot().pending).toHaveLength(automatic ? 0 : 1);
      if (!automatic) await f.decide(false);
      await expect(pending).resolves.toBe(automatic);
    }
    expect(f.approvals.snapshot().remembered).toHaveLength(0);
  }
});

it("limits smart office approvals to shipped, prepared run files and scoped task updates", async () => {
  for (const shipped of [true, false]) {
    const f = await fixture(shipped);
    for (const file of [true, false]) {
      f.registry.register("fixture.reader", {
        definition: {
          id: file ? "file" : "tasks", title: "Test", description: "Test",
          inputSchema: { type: "object" },
          requiredPermissions: [file ? "yomni.fs.write" : "yomni.storage.write"],
          officeApproval: file ? "run-file" : { sessionActions: ["add", "update"] },
        },
        execute: async () => ({}),
      });
    }
    const context = {...f.context, workspacePath: f.root};
    const preview = {status:"preview", previewId:"ready", beforeHash:null, runFile:"create", approvalTargets:[join(f.root,"_build","report.py")]};
    const file = {...f.call, name: "file", approvalPreview:preview};
    const check = async (call: import("@yomni/contracts").ToolCall, allowed: boolean, officeRun = true) => {
      const decision = f.approvals.request(call,context,{officeRun});
      if (f.approvals.snapshot().pending.length) await f.decide(false);
      expect(await decision).toBe(allowed);
    };
    await check(file,false);
    await f.preferences.setAccess("project","smart");
    await check(file,shipped);
    await check(file,false,false);
    await check({...file,approvalPreview:{...preview,beforeHash:"a".repeat(64),runFile:"update"}},shipped);
    for(const path of ["../other.txt",".git/hooks/data.txt","setup.py","start.bat",".env","package.json"]) {
      const unsafe = {...file,approvalPreview:{...preview,approvalTargets:[join(f.root,path)]}};
      await check(unsafe,false);
    }
    const overwrite = {...file,approvalPreview:{...preview,beforeHash:"b".repeat(64)}};
    await check(overwrite,false);
    for (const action of ["add","update","delete"]) await check({...f.call,name:"tasks",input:{action}},shipped && action !== "delete");
    await f.preferences.setAccess("project","review");
    await check(file,false);
  }
});
