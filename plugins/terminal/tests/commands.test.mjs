import { test } from "node:test";
import { processHost } from "./helpers/process-host.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const activate = (...args) => {
  const entry = require.resolve("../dist/index.cjs");
  delete require.cache[entry];
  return require(entry).activate(...args);
};
class FakePty {
  pid = 1;
  cols = 100;
  rows = 30;
  killed = 0;
  writes = [];
  outputs = new Set();
  exits = new Set();
  write(data) {
    this.writes.push(data);
  }
  resize(cols, rows) {
    this.cols = cols;
    this.rows = rows;
  }
  kill() {
    this.killed++;
  }
  onData(fn) {
    this.outputs.add(fn);
    return { dispose: () => this.outputs.delete(fn) };
  }
  onExit(fn) {
    this.exits.add(fn);
    return { dispose: () => this.exits.delete(fn) };
  }
  emit(data) {
    for (const fn of this.outputs) fn(data);
  }
}
async function fixture(work, create, storagePath = "storage") {
  const lifetime = new AbortController(),
    scopes = new Map(),
    generations = new Map(),
    ptys = [],
    browserCalls = [],
    disposers = [];
  const scope = (id) => {
    if (!scopes.has(id)) scopes.set(id, new AbortController());
    return scopes.get(id);
  };
  const createPty = async () => {
    const p = new FakePty();
    ptys.push(p);
    return create ? create(p) : p;
  };
  const host = {
    ...processHost(
      (id) => AbortSignal.any([lifetime.signal, scope(id).signal]),
      createPty,
    ),
    pluginId: "yomni.terminal",
    resourcePath: "resources",
    storagePath,
    signal: lifetime.signal,
    grantedPermissions: new Set(["yomni.process.spawn", "yomni.terminal.control"]),
    withCallPolicy: (_policy, operation) => operation(),
    lifetime: {
      signal: lifetime.signal,
      revokedSignal: lifetime.signal,
      defer(dispose) {
        disposers.push(dispose);
        return () => disposers.splice(disposers.indexOf(dispose), 1);
      },
      finalize() {
        return () => {};
      },
    },
    catalog: { list: () => [], changes: async function* () {} },
    services: {
      remoteWorkspaceProcess: {
        call: async (method, { root, input }) => {
          assert.equal(method, "directory");
          return input === "." || !input ? root : `${root}/${input}`;
        },
      },
    },
    resources: { signal: (context) => scope(context.projectId).signal },
    config: { read: async () => ({ values: {} }) },
    panels: { open: async () => {}, close: async () => {} },
    invalidateUi() {},
  };
  const context = (id = "a", signal = new AbortController().signal) => ({
    projectId: id,
    sessionId: "session-" + id + (generations.get(id) ?? ""),
    workspacePath: "ssh://test/" + id,
    runId: "test",
    signal,
  });
  try {
    const contributions = await activate(host);
    const run = (name, input = {}, ctx = context()) =>
      contributions.commands
        .find((c) => c.id === "yomni.terminal." + name)
        .run(input, {
          context: ctx,
          command: { async execute(id, value) {
            browserCalls.push([id, value]);
            return { opened: true };
          } },
        });
    const panel = contributions.renderers.find((c) => c.id === "yomni.terminal.panel");
    const cleanup = async (id = "a") => {
      const ctx = context(id);
      const service = Object.values(contributions.services).find(
        (item) => item.contract === "yomni.agent-support.cleanup-provider",
      );
      await service.methods.deliver.call(
        {
          sessionId: ctx.sessionId,
          projectId: ctx.projectId,
          forgetDerivedData: false,
        },
        {
          ...ctx,
          caller: "test.agent",
          callerAuthority: { available: () => true },
        },
      );
      scope(id).abort();
      generations.set(id, (generations.get(id) || 0) + 1);
    };
    await work({
      run,
      context,
      panel,
      contributions,
      ptys,
      browserCalls,
      scope,
      scopes,
      lifetime,
      host,
      cleanup,
    });
  } finally {
    lifetime.abort();
    for (const dispose of disposers.reverse()) await dispose();
  }
}
test("Yomni command declarations match registration; panel is conversation-bound without act", () =>
  fixture(async (f) => {
    const manifest = JSON.parse(
      await readFile(new URL("../yomni-manifest.json", import.meta.url), "utf8"),
    );
    assert.deepEqual(
      f.contributions.commands.map(({ run, ...metadata }) => metadata),
      manifest.declarations.provides.commands,
    );
    assert.equal(f.panel.scope, "conversation");
    assert.equal(f.panel.act, undefined);
    assert.ok(f.panel.commands.includes("yomni.terminal.link"));
    assert.ok(f.panel.commands.includes("yomni.terminal.reference.focus"));
    assert.ok(f.panel.commands.includes("yomni.terminal.split"));
    assert.ok(f.panel.commands.includes("yomni.terminal.restart"));
    assert.ok(f.panel.commands.includes("yomni.files.open"));
    assert.ok(f.panel.commands.includes("yomni.host.browser.open"));
    assert.ok(f.panel.commands.includes("yomni.terminal.scrollback"));
    assert.ok(f.panel.commands.includes("yomni.terminal.quick-commands.list"));
    assert.ok(f.panel.commands.includes("yomni.terminal.quick-commands.change"));
    assert.ok(f.panel.commands.includes("yomni.terminal.quick-commands.run-new"));
    const link = f.contributions.commands.find((command) => command.id === "yomni.terminal.link");
    assert.ok(link.requiredPermissions.includes("yomni.fs.read"));
    const reference = f.contributions.commands.find(({ id }) => id === "yomni.terminal.reference.focus");
    assert.equal(reference.visibility, "private");
    assert.ok(manifest.permissions.includes("yomni.fs.read"));
    assert.ok(manifest.declarations.consumes.commands.some(({ id }) => id === "yomni.toast.show"));
    for (const command of f.contributions.commands) {
      if (!f.panel.commands.includes(command.id)) continue;
      for (const permission of command.requiredPermissions)
        assert.ok(f.panel.requiredPermissions.includes(permission), `${command.id} requires ${permission}`);
    }
  }));

test("quick commands persist across activation and isolate project edits", async () => {
  const storage = await mkdtemp(join(tmpdir(), "yomni-terminal-quick-commands-"));
  const save = {
    action: "save", id: "one", revision: 0, label: "Project command",
    command: "pwd", appendEnter: false, projectOnly: true,
  };
  try {
    await fixture(async ({ run, context, ptys }) => {
      const a = { tabId: (await run("open")).tabId };
      const b = { tabId: (await run("open", {}, context("b"))).tabId };
      const global = { ...save, id: "two", label: "Global command", projectOnly: false };
      assert.throws(() => run("quick-commands.change", { ...a, ...save }, context("b")), /unavailable/);
      await Promise.all([
        run("quick-commands.change", { ...a, ...save }),
        run("quick-commands.change", { ...b, ...global }, context("b")),
      ]);
      await assert.rejects(run("quick-commands.change", { ...a, ...save }), /changed/);
      await assert.rejects(run("quick-commands.run-new", { ...a, id: "one", revision: 0 }), /changed or is unavailable/);
      await assert.rejects(run("quick-commands.run-new", { ...b, id: "one", revision: 1 }, context("b")), /changed or is unavailable/);
      await assert.rejects(run("quick-commands.change", {
        ...b, action: "delete", id: "one", revision: 1,
      }, context("b")), /unavailable/);
      assert.deepEqual((await run("quick-commands.list", a)).commands.map((item) => item.id), ["one", "two"]);
      assert.deepEqual((await run("quick-commands.list", b, context("b"))).commands.map((item) => item.id), ["two"]);
      assert.ok(ptys.every((pty) => !pty.writes.length));
    }, undefined, storage);

    await fixture(async ({ run }) => {
      const a = { tabId: (await run("open")).tabId };
      const changed = await run("quick-commands.change", {
        ...a, ...save, revision: 1, label: "Renamed",
      });
      assert.equal(changed.commands[0].label, "Renamed");
      assert.equal(changed.commands[0].revision, 2);
      const removed = await run("quick-commands.change", {
        ...a, action: "delete", revision: 2, id: save.id,
      });
      assert.deepEqual(removed.commands.map((item) => item.id), ["two"]);
    }, undefined, storage);
  } finally {
    await rm(storage, { recursive: true, force: true });
  }
});

test("scrollback clear stays with the originating PTY and preserves its stream positions", () =>
  fixture(async ({ run, context, panel, ptys }) => {
    const tab = await run("open");
    const input = { tabId: tab.tabId };
    const earlier = "old output\r\n\x1b[31";
    ptys[0].emit(earlier);
    const snapshot = run("read", input);
    assert.deepEqual(run("scrollback", input), { clearOffsets: [] });
    assert.throws(() => run("scrollback", { ...input, clearThrough: snapshot.nextCursor + 1 }), /position/);
    assert.throws(() => run("scrollback", { ...input, clearThrough: snapshot.nextCursor }, context("b")), /unavailable/);
    assert.deepEqual(run("scrollback", { ...input, clearThrough: snapshot.nextCursor }), { clearOffsets: [earlier.length] });

    const following = "mnew output\x1b[0m\r\n";
    ptys[0].emit(following);
    const resource = JSON.stringify(input);
    const resumed = await panel.render({ locale: "en", resource }, context());
    assert.equal(resumed.data.tabId, tab.tabId);
    assert.equal(ptys.length, 1);
    assert.deepEqual(run("scrollback", { ...input, clearThrough: 0 }), { clearOffsets: [earlier.length] });
    const continued = run("read", { ...input, cursor: earlier.length });
    assert.equal(continued.raw, following);
    assert.equal(continued.nextCursor, earlier.length + following.length);
    assert.equal(continued.alive, true);
    assert.deepEqual(run("scrollback", { ...input, clearThrough: continued.nextCursor }), {
      clearOffsets: [earlier.length, continued.nextCursor],
    });
    assert.equal(ptys[0].writes.length, 0);
  }));

test("system links use the shell service only for a terminal in the caller's session", () =>
  fixture(async ({ run, context, host }) => {
    const tab = await run("open");
    const requests = [];
    host.services.shell = { call: async (...args) => requests.push(args.slice(0, 2)) };
    const input = { tabId: tab.tabId, action: "system", url: "https://example.com/" };
    await run("link", input);
    await assert.rejects(run("link", input, context("b")));
    await assert.rejects(run("link", { ...input, url: "file:///C:/index.html" }));
    assert.deepEqual(requests, [["openExternal", { url: "https://example.com/" }]]);
  }));

test("both browser destinations use the originating remote terminal's process for loopback URLs", () =>
  fixture(async ({ run, context, ptys, browserCalls }) => {
    const a = await run("open");
    const b = await run("open", {}, context("b"));
    const link = { tabId: a.tabId, url: "http://localhost:3000/guide?q=one#start" };
    await run("link", { ...link, action: "browser" });
    await run("link", { ...link, action: "system" });
    await run("link", { ...link, tabId: b.tabId, action: "system" }, context("b"));
    await assert.rejects(run("link", { ...link, action: "browser" }, context("b")));
    const [inside, system, other] = browserCalls.map(([id, input]) => {
      assert.equal(id, "yomni.host.browser.open");
      assert.equal(input.url, link.url);
      return input;
    });
    assert.equal(inside.destination, "provider");
    assert.equal(system.destination, "system");
    assert.equal(inside.workspaceProcessId, system.workspaceProcessId);
    assert.notEqual(inside.workspaceProcessId, a.tabId);
    assert.notEqual(inside.workspaceProcessId, other.workspaceProcessId);
    for (const exit of ptys[0].exits) exit({ exitCode: 255 });
    await assert.rejects(run("link", { ...link, action: "system" }), /SSH connection has closed/);
    assert.equal(browserCalls.length, 3);
  }));

test("a local source link supports the default app and its containing folder", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yomni-terminal-open-"));
  try {
    const file = join(directory, "source file.ts");
    await writeFile(file, "export const count = 1;\n");
    const path = await realpath(file);
    const parent = await realpath(directory);
    await fixture(async ({ run, context, host }) => {
      const ctx = { ...context(), workspacePath: directory };
      host.config.read = async () => ({ values: { integratedShell: "bash" } });
      const tab = await run("open", {}, ctx);
      const requests = [];
      host.services.shell = {
        async call(method, target) {
          requests.push([method, target]);
          return "";
        },
      };
      assert.deepEqual(await run("link", { tabId: tab.tabId, action: "resolve", path: "./source file.ts" }, ctx), {
        path, kind: "file", copyPath: path, containingFolder: parent,
      });
      await run("link", { tabId: tab.tabId, action: "system", path }, ctx);
      await run("link", { tabId: tab.tabId, action: "system", path: parent }, ctx);
      assert.deepEqual(requests, [["openPath", { path }], ["openPath", { path: parent }]]);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SSH links use the terminal's connection, reported directory and remote home", () =>
  fixture(async ({ run, context, host }) => {
    const files = new Set([
      "ssh://test/a/index.html",
      "ssh://test/a/sub%20folder/index.html",
      "ssh://test/home/dev/source.ts",
      "ssh://test/a/sub%20folder",
    ]);
    const calls = [];
    host.services.remoteWorkspaceRead = {
      async call(method, { operation, args }, scope) {
        assert.equal(method, "file");
        assert.equal(scope.projectId, "a");
        assert.equal(scope.sessionId, "session-a");
        const path = args[0];
        calls.push(path);
        if (operation === "realpath" && path === "ssh://test/~") return "ssh://test/home/dev";
        if (!files.has(path)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
        return operation === "realpath" ? path : {
          isDirectory: () => path.endsWith("sub%20folder"),
          isFile: () => !path.endsWith("sub%20folder"),
        };
      },
    };
    const tab = await run("open");
    const resolve = (path, cwd) => run("link", { tabId: tab.tabId, action: "resolve", path, cwd });
    assert.deepEqual(await resolve("./index.html"), {
      path: "ssh://test/a/index.html", kind: "file", copyPath: "/a/index.html", containingFolder: "ssh://test/a",
    });
    assert.deepEqual(await resolve("./index.html", "/a/sub folder"), {
      path: "ssh://test/a/sub%20folder/index.html", kind: "file",
      copyPath: "/a/sub folder/index.html", containingFolder: "ssh://test/a/sub%20folder",
    });
    assert.deepEqual(await resolve("//terminal-host/a/sub folder"), {
      path: "ssh://test/a/sub%20folder", kind: "directory", copyPath: "/a/sub folder",
    });
    assert.deepEqual(await resolve("./~/source.ts"), {
      path: "ssh://test/home/dev/source.ts", kind: "file",
      copyPath: "/home/dev/source.ts", containingFolder: "ssh://test/home/dev",
    });
    assert.equal(await resolve("./missing.html"), null);
    const previousCalls = calls.length;
    assert.equal(await resolve("ssh://other/a/index.html"), null);
    await assert.rejects(run("link", { tabId: tab.tabId, action: "resolve", path: "./index.html" }, context("b")), /unavailable/);
    await assert.rejects(run("link", { tabId: tab.tabId, action: "system", path: "./index.html" }), /in Yomni/);
    assert.equal(calls.length, previousCalls);
  }));

test("opening an agent terminal from an empty project defers launch to its conversation panel", () =>
  fixture(async ({ run, context, host, ptys }) => {
    const ticket = "48c9efcb-c501-42b1-92e4-bbd61e6f75c1";
    const ctx = { ...context(), sessionId: "", workspacePath: process.cwd() };
    const opens = [];
    host.services.connections = {
      call: async () => assert.fail("the ticket was redeemed before a conversation existed"),
    };
    host.panels.open = async (...args) => { opens.push(args); };
    await run("open", { agentLaunchTicket: ticket }, ctx);
    assert.equal(ptys.length, 0);
    assert.deepEqual(opens, [["yomni.terminal.panel", JSON.stringify({ agentLaunchTicket: ticket }), ctx]]);
  }));

test("wait delivers consecutive output after buffer rotation without repeats", () =>
  fixture(async (f) => {
    const tab = await f.run("open");
    f.ptys[0].emit("x".repeat(1_000_000));
    assert.equal(
      (await f.run("wait", { tabId: tab.tabId, idleMs: 100 })).text.length,
      1_000_000,
    );
    for (let i = 0; i < 3; i++) {
      f.ptys[0].emit(`\x1b[31m界🌏 round ${i}\x1b[0m\r\n`);
      const next = await f.run("wait", { tabId: tab.tabId, idleMs: 100 });
      assert.equal(next.text, `界🌏 round ${i}\r\n`);
      assert.equal(next.lostOutput, false);
    }
    assert.equal(
      (await f.run("wait", { tabId: tab.tabId, idleMs: 100 })).text,
      "",
    );
  }));

test("wait reports evicted output then resumes its absolute cursor", () =>
  fixture(async (f) => {
    const tab = await f.run("open");
    f.ptys[0].emit("x".repeat(1_000_020));
    const first = await f.run("wait", { tabId: tab.tabId, idleMs: 100 });
    assert.equal(first.lostOutput, true);
    assert.equal(first.text.length, 1_000_000);
    f.ptys[0].emit("y".repeat(1_000_001));
    assert.equal(
      (await f.run("wait", { tabId: tab.tabId, idleMs: 100 })).lostOutput,
      true,
    );
    f.ptys[0].emit("AFTER_EVICTION");
    const next = await f.run("wait", { tabId: tab.tabId, idleMs: 100 });
    assert.equal(next.text, "AFTER_EVICTION");
    assert.equal(next.lostOutput, false);
  }));
test("navigation keeps the process; new project and changed directory cannot control it", () =>
  fixture(async (f) => {
    const navigation = new AbortController(),
      a = f.context("a", navigation.signal);
    const opened = await f.run("open", {}, a);
    navigation.abort();
    assert.equal(f.ptys[0].killed, 0);
    assert.equal(
      (await f.run("read", { tabId: opened.tabId })).tabId,
      opened.tabId,
    );
    assert.throws(
      () => f.run("read", { tabId: opened.tabId }, f.context("b")),
      /unavailable/,
    );
    assert.throws(
      () =>
        f.run(
          "read",
          { tabId: opened.tabId },
          { ...f.context(), workspacePath: "ssh://test/other" },
        ),
      /unavailable/,
    );
    await f.run("input", { tabId: opened.tabId, data: "a-only" });
    assert.deepEqual(f.ptys[0].writes, ["a-only"]);
    const b = await f.run("open", {}, f.context("b"));
    assert.notEqual(b.tabId, opened.tabId);
  }));
test("session cleanup kills only its PTY; a new session cannot reuse it or old output", () =>
  fixture(async (f) => {
    const a = await f.run("open"),
      b = await f.run("open", {}, f.context("b"));
    const output = [...f.ptys[0].outputs][0];
    await f.cleanup("a");
    assert.equal(f.ptys[0].killed, 1);
    assert.equal(f.ptys[1].killed, 0);
    assert.throws(() => f.run("read", { tabId: a.tabId }), /unavailable/);
    f.scopes.set("a", new AbortController());
    const next = await f.run("open");
    output("late-old-output");
    assert.notEqual(next.tabId, a.tabId);
    assert.equal((await f.run("read", { tabId: next.tabId })).raw, "");
    assert.equal(
      (await f.run("read", { tabId: b.tabId }, f.context("b"))).raw,
      "",
    );
  }));
test("concurrent panel renders share one PTY and actual port close is idempotent", () =>
  fixture(async (f) => {
    const request = {
        id: f.panel.id,
        sessionId: "session-a",
        locale: "zh-CN",
        resource: "manual-1",
      },
      ctx = f.context();
    const [one, two] = await Promise.all([
      f.panel.render(request, ctx),
      f.panel.render(request, ctx),
    ]);
    assert.equal(one.data.tabId, two.data.tabId);
    assert.equal(f.ptys.length, 1);
    assert.equal(one.title, "终端");
    assert.equal(one.data.binding.sessionId, "session-a");
    const port = f.panel.bindTerminal(request, ctx);
    port.close();
    port.close();
    assert.equal(f.ptys[0].killed, 1);
  }));
test("a PTY completing startup after session cleanup is killed and never registered", async () => {
  let release, entered;
  const waiting = new Promise((r) => {
    entered = r;
  });
  await fixture(
    async (f) => {
      const opening = f.run("open");
      await waiting;
      await f.cleanup("a");
      release();
      await assert.rejects(opening);
      assert.equal(f.ptys[0].killed, 1);
      f.scopes.set("a", new AbortController());
      assert.deepEqual((await f.run("list")).terminals, []);
    },
    (p) =>
      new Promise((resolve) => {
        release = () => resolve(p);
        entered();
      }),
  );
});

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const requestFor = (f) => ({
  id: f.panel.id,
  sessionId: f.context().sessionId,
  locale: "en",
  resource: "manual-review",
});

test("focus and close use the original manual panel resource", () =>
  fixture(async (f) => {
    const opened = [],
      closed = [];
    f.host.panels.open = async (id, resource) => opened.push({ id, resource });
    f.host.panels.close = async (id, resource) => closed.push({ id, resource });
    const context = { ...f.context(), workspacePath: await realpath(process.cwd()) };
    const request = requestFor(f);
    const view = await f.panel.render(request, context);
    await f.run("focus", { tabId: view.data.tabId }, context);
    assert.equal(opened.at(-1).resource, request.resource);
    const focused = await f.panel.render(
      { ...request, resource: opened.at(-1).resource },
      context,
    );
    assert.equal(focused.data.tabId, view.data.tabId);
    assert.equal(f.ptys.length, 1);
    assert.deepEqual(await f.run("reference.focus", {
      source: { tabId: view.data.tabId }, reference: `term_${view.data.tabId}`,
    }, context), { opened: true });
    assert.equal(opened.at(-1).resource, request.resource);
    await f.run("close", { tabId: view.data.tabId }, context);
    assert.equal(closed.at(-1).resource, request.resource);
    assert.equal(f.ptys[0].killed, 1);
  }));

test("restarting keeps the original pane resource and updates its bound process port", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-restart-"));
  try {
    await fixture(async (f) => {
      const context = { ...f.context(), workspacePath: await realpath(root) };
      const request = requestFor(f);
      const { data } = await f.panel.render(request, context);
      const input = { tabId: data.tabId };
      const port = f.panel.bindTerminal(request, context);
      const previousProcess = port.processId;
      assert.ok(previousProcess);
      assert.equal(data.restartable, true);
      f.ptys[0].emit("previous output\r\n");
      for (const exit of f.ptys[0].exits) exit({ exitCode: 0 });
      assert.equal(port.snapshot().alive, false);
      f.host.panels.open = async () => { throw new Error("Restart must reuse its pane"); };
      const restarted = await f.run("restart", input, context);
      assert.equal(restarted.tabId, data.tabId);
      assert.equal(port.snapshot().alive, true);
      assert.notEqual(port.processId, previousProcess);
      assert.equal(port.snapshot().raw, "");
      await port.write("replacement input");
      assert.deepEqual(f.ptys[0].writes, []);
      assert.deepEqual(f.ptys[1].writes, ["replacement input"]);
      assert.equal((await f.panel.render(request, context)).data.tabId, data.tabId);
      assert.equal(f.ptys.length, 2);
      await assert.rejects(f.run("restart", input, context), /exited shell/);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("splitting uses the reported directory and rolls back only the rejected child pane", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-split-"));
  try {
    const child = join(root, "with space");
    await mkdir(child);
    await fixture(async (f) => {
      const context = { ...f.context(), workspacePath: await realpath(root) };
      const request = requestFor(f);
      const { data } = await f.panel.render(request, context);
      let placement;
      f.host.panels.open = async (id, resource, scope, options) => {
        placement = { id, resource, scope, options };
      };
      const input = { tabId: data.tabId, cwd: child, axis: "horizontal" };
      assert.deepEqual(await f.run("split", input, context), { opened: true });
      assert.equal(placement.id, f.panel.id);
      assert.equal(placement.scope.sessionId, context.sessionId);
      assert.deepEqual(placement.options, {
        splitFrom: { resource: request.resource, axis: "horizontal" },
      });
      const childTab = JSON.parse(placement.resource).tabId;
      assert.notEqual(childTab, data.tabId);
      assert.equal((await f.run("read", { tabId: childTab }, context)).cwd, await realpath(child));
      assert.equal(f.ptys[0].killed, 0);
      assert.equal(f.ptys[1].killed, 0);

      f.host.panels.open = async () => { throw new Error("The pane moved"); };
      await assert.rejects(f.run("split", input, context), /The pane moved/);
      assert.equal(f.ptys[0].killed, 0);
      assert.equal(f.ptys[1].killed, 0);
      assert.equal(f.ptys[2].killed, 1);
      assert.equal((await f.run("list", {}, context)).terminals.length, 2);
      await assert.rejects(f.run("split", { ...input, cwd: join(root, "missing") }, context));
      assert.equal(f.ptys.length, 3);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("wait rejects when its terminal closes, without returning old output", () =>
  fixture(async (f) => {
    const tab = await f.run("open");
    f.ptys[0].emit("OLD OUTPUT");
    const waiting = f.run("wait", { tabId: tab.tabId, idleMs: 100 });
    const rejected = assert.rejects(waiting, /unavailable/);
    await f.run("close", { tabId: tab.tabId });
    await rejected;
    assert.equal(f.ptys[0].killed, 1);
  }));

test("a new session starts a fresh panel after cleanup; late old PTY is killed", async () => {
  const entered = deferred(),
    release = deferred();
  let starts = 0;
  await fixture(
    async (f) => {
      const request = requestFor(f);
      const oldRender = f.panel.render(request, f.context());
      await entered.promise;
      await f.cleanup("a");
      f.scopes.set("a", new AbortController());
      const nextRequest = { ...request, sessionId: f.context().sessionId };
      const next = await f.panel.render(nextRequest, f.context());
      assert.equal(f.ptys.length, 2);
      assert.ok(next.data.tabId);
      f.ptys[1].emit("NEW OUTPUT");
      release.resolve();
      const old = await oldRender;
      assert.ok(old.data.startupError);
      assert.equal(old.data.tabId, undefined);
      assert.equal(f.ptys[0].killed, 1);
      assert.equal(f.ptys[1].killed, 0);
      assert.equal(
        (await f.run("read", { tabId: next.data.tabId })).raw,
        "NEW OUTPUT",
      );
      assert.equal(
        (await f.panel.render(nextRequest, f.context())).data.tabId,
        next.data.tabId,
      );
    },
    async (p) => {
      if (++starts === 1) {
        entered.resolve();
        await release.promise;
      }
      return p;
    },
  );
});

test("session cleanup rejects a pending wait while a new session starts", () =>
  fixture(async (f) => {
    const old = await f.run("open");
    f.ptys[0].emit("OLD OUTPUT");
    const waiting = f.run("wait", { tabId: old.tabId, idleMs: 100 });
    const rejected = assert.rejects(waiting, /unavailable|aborted/);
    await f.cleanup("a");
    f.scopes.set("a", new AbortController());
    const next = await f.run("open");
    await rejected;
    assert.equal((await f.run("read", { tabId: next.tabId })).raw, "");
    assert.equal(f.ptys[0].killed, 1);
  }));

test("render cannot start a terminal after directory I/O spans session cleanup", () =>
  fixture(async (f) => {
    const entered = deferred(),
      release = deferred();
    const service = f.host.services.remoteWorkspaceProcess;
    const directory = service.call;
    service.call = async (...args) => {
      entered.resolve();
      await release.promise;
      return directory(...args);
    };
    const rendering = f.panel.render(requestFor(f), f.context());
    await entered.promise;
    await f.cleanup("a");
    f.scopes.set("a", new AbortController());
    release.resolve();
    const old = await rendering;
    assert.ok(old.data.startupError);
    assert.equal(old.data.tabId, undefined);
    assert.equal(f.ptys.length, 0);
  }));

test("tool slots replace legacy approval/result UI and use private presentation commands", () =>
  fixture(async (f) => {
    const manifest = JSON.parse(
      await readFile(new URL("../yomni-manifest.json", import.meta.url), "utf8"),
    );
    assert.deepEqual(
      f.contributions.slotContributions,
      manifest.declarations.consumes.slots,
    );
    assert.deepEqual(
      f.contributions.renderers.map((item) => item.id),
      ["yomni.terminal.panel"],
    );
    const read = f.contributions.commands.find(
      (c) => c.id === "yomni.terminal.presentation.read",
    );
    assert.equal(read.visibility, "private");
    assert.equal(read.readOnly, true);
    const preview = {
      command: "echo approved",
      description: "检查",
      cwd: "ssh://test/a",
      shell: "/bin/sh",
    };
    const request = {
      id: "yomni.agent-tools.ui.tool.approval",
      locale: "zh-CN",
      sessionId: "session-a",
      approvalId: "approval-a",
      toolCallId: "call-a",
      tool: {
        name: "terminal_execute",
        input: { command: "do not use me" },
        result: JSON.stringify(preview),
      },
    };
    const view = await read.run({}, { request, context: f.context() });
    assert.equal(view.data.command, preview.command);
    assert.equal(view.data.approval, true);
    const act = f.contributions.commands.find(
      (c) => c.id === "yomni.terminal.presentation.act",
    );
    await assert.rejects(
      act.run({ action: "stop" }, { request, context: f.context() }),
      /Read-only/,
    );
    const pending = await read.run(
      {},
      {
        request: {
          ...request,
          approvalId: undefined,
          tool: {
            name: "terminal_execute",
            input: { command: "pending", interactive: true },
          },
        },
        context: f.context(),
      },
    );
    assert.equal(pending.data.inputReady, false);
    assert.equal(pending.live, true);
    const done = await read.run(
      {},
      {
        request: {
          ...request,
          approvalId: undefined,
          tool: {
            name: "terminal_session",
            input: {},
            result: JSON.stringify({ sessions: [] }),
          },
        },
        context: f.context(),
      },
    );
    assert.deepEqual(done.data.sessions, []);
    await assert.rejects(
      read.run(
        {},
        {
          request: { ...request, tool: { name: "unrelated", input: {} } },
          context: f.context(),
        },
      ),
      /binding/,
    );
  }));
