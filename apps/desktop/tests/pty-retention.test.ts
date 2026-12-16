import { EventEmitter, on } from "node:events";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import JSZip from "jszip";
import { DiagnosticLog } from "../src/main/infrastructure/diagnostic-log";
import type { ProcessSnapshot } from "@yomni/contracts";
import { PtyRetention } from "../src/main/processes/pty-retention";
import { startProcess } from "../src/main/processes/process-adapter";
import { processCommandFixture } from "./process-command-fixture";
import { ptyWorker } from "./fixtures/pty-worker";

const worker = ptyWorker();
const caller = new AsyncLocalStorage<string>();
const windows = it.runIf(process.platform === "win32");
let root: string;
const cleanup: Array<() => void> = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pty-restart-"));
});
afterEach(async () => {
  for (const stop of cleanup.splice(0)) stop();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

function desktop(
  owner = "test.shell",
  user: string | null = "local-user",
  profile = "profile",
  account: "enabled" | "disabled" | "error" = "enabled",
) {
  const lifetime = new AbortController();
  const emitter = new EventEmitter();
  const accountReaders: Array<string | undefined> = [];
  let revision = 0;
  const snapshot = () => ({
    revision,
    session: { user: user ? { id: user } : null },
  });
  const retention = new PtyRetention(root, profile, () =>
    account === "disabled"
      ? undefined
      : {
          call: async () => {
            accountReaders.push(caller.getStore());
            if (account === "error") throw new Error("account read failed");
            return snapshot();
          },
          subscribe: async function* (_, scope) {
            accountReaders.push(caller.getStore());
            for await (const [change] of on(emitter, "changed", {
              signal: scope?.signal,
            }))
              yield change;
          },
        },
  );
  const enableAccount = () => {
    account = "enabled";
    retention.bindingChanged();
  };
  const start = vi.fn(
    (
      input: Parameters<typeof startProcess>[0],
      events: Parameters<typeof startProcess>[1],
    ) => startProcess(input, events, worker()),
  );
  const diagnostics = new DiagnosticLog(join(root, "logs"), "test");
  const bindingValid = vi.fn(async () => true);
  const { api, processes } = processCommandFixture(
    lifetime.signal,
    owner,
    start,
    retention,
    diagnostics,
    bindingValid,
  );
  cleanup.push(() => {
    lifetime.abort();
    retention.close();
  });
  const context = {
    signal: new AbortController().signal,
    workspacePath: root,
    projectId: "project",
    sessionId: "session",
    runId: "run",
  };
  const command = async (name: string, input: object, overrides = {}) =>
    (await api.command!({ ...context, ...overrides }).execute(
      "yomni.process." + name,
      input,
    )) as ProcessSnapshot;
  const open = (overrides = {}, binding = {}) =>
    command(
      "start",
      {
        mode: "pty",
        scope: "session",
        terminalKey: "pane",
        cwd: root,
        executable: execFileSync("where.exe", ["node.exe"], {
          encoding: "utf8",
          windowsHide: true,
        }).split(/\r?\n/)[0]!,
        args: [
          "-e",
          [
            "const timeout=setTimeout(()=>process.exit(12),20000);",
            "console.log('UNSTORED-OUTPUT-'+process.pid);",
            "let count=0; process.stdin.on('data',data=>{",
            "if(data.toString().trim()==='finish') setTimeout(()=>process.exit(23),250);",
            "console.log('N'+(++count)+'-'+data.toString().trim());",
            "});",
          ].join(""),
        ],
        env: { PTY_FIXTURE: "UNSTORED-ENV" },
        ...overrides,
      },
      binding,
    );
  const resume = (overrides = {}, binding = {}) =>
    command("reconnect", { terminalKey: "pane", ...overrides }, binding);
  const keep = (item: ProcessSnapshot, enabled = true) =>
    command("retain", { processId: item.processId, enabled });
  const port = (item: ProcessSnapshot) =>
    api.processPort!(context, item.processId);
  const quit = () => {
    processes.prepareForQuit();
    lifetime.abort();
  };
  const change = (next: string | null) => {
    user = next;
    revision++;
    emitter.emit("changed", snapshot());
  };
  return {
    open,
    resume,
    keep,
    change,
    quit,
    port,
    start,
    command,
    retention,
    lifetime,
    processes,
    enableAccount,
    diagnostics,
    accountReaders,
    bindingValid,
  };
}

function dead(pid: number) {
  return vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), {
    timeout: 4000,
  });
}
async function records() {
  const dir = join(root, "processes", "retained-pty");
  return (await readdir(dir)).map((name) => join(dir, name));
}

windows(
  "the profile reconnects only the selected pane and never replays the launch command",
  async () => {
    const one = desktop();
    const selected = await one.open();
    const other = await one.open({ terminalKey: "other" });
    const old = one.port(selected);
    old.write("before\r");
    await vi.waitFor(() => expect(old.snapshot().raw).toContain("N1-before"), {
      timeout: 4000,
    });
    expect((await one.keep(selected)).terminal?.retained).toBe(true);
    expect((await one.keep(selected)).terminal?.retained).toBe(true);
    const files = await records();
    expect(files).toHaveLength(1);
    expect(await readFile(files[0]!, "utf8")).not.toMatch(
      /UNSTORED|before|local-user|process\.stdin/,
    );
    one.quit();
    old.close?.();
    await dead(other.pid!);
    expect(process.kill(selected.pid!, 0)).toBe(true);
    expect(() => old.write("stale")).toThrow();

    const two = desktop();
    for (const otherScope of [{ sessionId: "wrong" }, { projectId: "wrong" }])
      await expect(two.resume({}, otherScope)).rejects.toThrow("unavailable");
    await expect(desktop("other.shell").resume()).rejects.toThrow(
      "unavailable",
    );
    await expect(
      desktop("test.shell", "local-user", "other-profile").resume(),
    ).rejects.toThrow("unavailable");
    await expect(two.resume({ terminalKey: "other" })).rejects.toThrow(
      "unavailable",
    );
    const resumed = await two.resume();
    expect(resumed.processId).not.toBe(selected.processId);
    expect(resumed.pid).toBe(selected.pid);
    expect(resumed.terminal).toMatchObject({
      retained: true,
      reconnected: true,
    });
    expect(two.start).not.toHaveBeenCalled();
    await expect(two.resume()).rejects.toThrow("already connected");
    const fresh = two.port(resumed);
    fresh.write("after\r");
    await vi.waitFor(() => expect(fresh.snapshot().raw).toContain("N2-after"));
    expect(fresh.snapshot().raw.match(/N1-before/g)).toHaveLength(1);
    fresh.close!();
    await dead(selected.pid!);
    await vi.waitFor(async () => expect(await records()).toEqual([]));
  },
  15_000,
);

windows(
  "the desktop monitors account changes without requiring the calling plugin to read accounts",
  async () => {
    const f = caller.run("desktop", () => desktop());
    await caller.run("shell", async () => {
      const item = await f.open();
      await f.keep(item);
      expect(f.accountReaders).toEqual(["desktop", "desktop"]);
      expect(caller.getStore()).toBe("shell");
      f.change(null);
      await dead(item.pid!);
    });
  },
);

windows.each(["retain", "reconnect"])(
  "retires the record if a shell exits during final %s workspace validation",
  async (action) => {
    const first = desktop();
    const item = await first.open();
    if (action === "reconnect") {
      await first.keep(item);
      first.quit();
    }
    const current = action === "reconnect" ? desktop() : first;
    let exited = false;
    current.bindingValid
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(async () => {
        const [live] = (await current.command(
          "list",
          {},
        )) as unknown as ProcessSnapshot[];
        expect(live!.pid).toBe(item.pid);
        current.port(live!).write("finish\r");
        await vi.waitFor(
          async () => {
            expect(await current.command("list", {})).toMatchObject([
              { status: "exited" },
            ]);
          },
          { timeout: 3000 },
        );
        exited = true;
        return true;
      });
    const result =
      action === "reconnect" ? current.resume() : current.keep(item);
    await expect(result).rejects.toMatchObject({ code: "PTY_ENDED" });
    expect(exited).toBe(true);
    expect(await records()).toEqual([]);
    await dead(item.pid!);
  },
);

windows.each([
  "logout",
  "switch",
  "disable",
  "opt-out",
  "explicit stop",
  "session deletion",
])(
  "releases a retained terminal on %s and discards the reconnect record",
  async (action) => {
    const f = desktop();
    const item = await f.open();
    await f.keep(item);
    if (action === "logout") f.change(null);
    if (action === "switch") f.change("second");
    if (action === "disable") f.lifetime.abort();
    if (action === "explicit stop")
      await f.command("stop", { processId: item.processId });
    if (action === "session deletion")
      f.processes.cleanupSession("test.shell", "session");
    if (action === "opt-out") {
      expect((await f.keep(item, false)).terminal?.retained).toBe(false);
      expect(process.kill(item.pid!, 0)).toBe(true);
      f.quit();
    }
    await dead(item.pid!);
    await vi.waitFor(async () => expect(await records()).toEqual([]));
  },
  10_000,
);

windows(
  "opening a separate profile under the same data root never retires the first profile",
  async () => {
    const one = desktop();
    const item = await one.open();
    await one.keep(item);
    one.quit();
    const other = desktop("test.shell", null, "guest");
    await other.retention.initialize();
    const next = desktop();
    const session = await next.resume();
    expect(session.pid).toBe(item.pid);
    next.port(session).close?.();
    await dead(item.pid!);
  },
  10_000,
);

windows(
  "deleting an unopened conversation releases only its own detached terminals",
  async () => {
    const first = desktop();
    const keep = await first.open();
    const target = await first.open(
      { terminalKey: "another" },
      { sessionId: "delete-me" },
    );
    await first.keep(keep);
    await first.command(
      "retain",
      { processId: target.processId, enabled: true },
      { sessionId: "delete-me" },
    );
    first.quit();
    const other = desktop("other.shell");
    const removed = { sessionId: "delete-me", workspacePath: undefined };
    await other.command("release-retained", {}, removed);
    expect(await records()).toHaveLength(2);
    const next = desktop();
    await next.command(
      "release-retained",
      {},
      { ...removed, projectId: "other-project" },
    );
    expect(await records()).toHaveLength(2);
    await next.command("release-retained", {}, removed);
    await dead(target.pid!);
    await next.command("release-retained", {}, removed);
    expect(await records()).toHaveLength(1);
    const resumed = await next.resume();
    expect(resumed.pid).toBe(keep.pid);
    next.port(resumed).close?.();
    await dead(keep.pid!);
  },
  12_000,
);

windows(
  "relocating a profile retires still-detached panes without opening their conversations",
  async () => {
    const first = desktop();
    const item = await first.open();
    await first.keep(item);
    first.quit();
    const next = desktop();
    await next.retention.initialize();
    next.retention.close();
    try {
      await next.retention.releaseProfile();
      await dead(item.pid!);
      expect(await records()).toEqual([]);
      expect(next.start).not.toHaveBeenCalled();
    } finally {
      if ((await records()).length) {
        const recovery = desktop();
        await recovery.command("release-retained", {});
        await dead(item.pid!);
      }
    }
  },
  10_000,
);

windows(
  "keeps the live opt-out authoritative if the old metadata cannot be removed",
  async () => {
    const f = desktop();
    const item = await f.open();
    await f.keep(item);
    vi.spyOn(f.retention, "forget").mockRejectedValueOnce(
      new Error("Storage unavailable"),
    );
    expect((await f.keep(item, false)).terminal?.retained).toBe(false);
    expect(process.kill(item.pid!, 0)).toBe(true);
    f.quit();
    await dead(item.pid!);
  },
  10_000,
);

windows(
  "a signed-out desktop also retires a disconnected pane before the panel is opened",
  async () => {
    const f = desktop();
    const item = await f.open();
    await f.keep(item);
    f.quit();
    const next = desktop("test.shell", null);
    await next.retention.initialize();
    await dead(item.pid!);
    expect(await records()).toEqual([]);
    await expect(next.resume()).rejects.toThrow("unavailable");
    expect(next.start).not.toHaveBeenCalled();
  },
  10_000,
);

windows(
  "local-only profiles retain their shell until an account provider takes ownership",
  async () => {
    const first = desktop("test.shell", null, "profile", "disabled");
    const item = await first.open();
    await first.keep(item);
    first.quit();
    const next = desktop("test.shell", null, "profile", "disabled");
    expect((await next.resume()).pid).toBe(item.pid);
    next.enableAccount();
    await dead(item.pid!);
    await vi.waitFor(async () => expect(await records()).toEqual([]));
  },
  10_000,
);

windows(
  "the diagnostic zip distinguishes a busy terminal from an offline exit without its connection details",
  async () => {
    const first = desktop();
    const item = await first.open();
    await first.keep(item);
    const saved = JSON.parse(await readFile((await records())[0]!, "utf8"));
    await expect(first.resume()).rejects.toMatchObject({ code: "PTY_IN_USE" });
    const port = first.port(item);
    port.write("finish\r");
    await vi.waitFor(() => expect(port.snapshot().raw).toContain("N1-finish"));
    first.quit();
    await dead(item.pid!);
    const next = desktop();
    await expect(next.resume()).rejects.toMatchObject({ code: "PTY_ENDED" });
    expect(next.start).not.toHaveBeenCalled();
    expect(await records()).toEqual([]);
    const zip = await JSZip.loadAsync(await next.diagnostics.archive(1));
    const report = JSON.parse(await zip.file("report.json")!.async("text"));
    const examples = report.groups.map(
      (group: { example: unknown }) => group.example,
    );
    for (const code of ["PTY_IN_USE", "PTY_ENDED"])
      expect(examples).toContainEqual(
        expect.objectContaining({ code, operation: "terminal.reconnect" }),
      );
    const events = [];
    for (const file of Object.values(zip.files)) {
      const text = await file.async("text");
      if (file.name.endsWith(".jsonl")) {
        for (const line of text.trim().split("\n"))
          events.push(JSON.parse(line).operation);
      }
      for (const value of [
        saved.ticket.secret,
        saved.ticket.id,
        saved.key,
        saved.session,
        saved.profile,
        saved.account,
        "local-user",
        "UNSTORED",
        "pty-restart-",
        "process.stdin",
        "N1-finish",
        "yomni-pty-",
      ])
        expect(text.includes(value)).toBe(false);
    }
    expect(events).toContain("terminal.retention.enabled");
    expect(events).toContain("terminal.detach");
  },
  10_000,
);

windows(
  "account snapshot failure does not fall back to a local-only profile",
  async () => {
    const first = desktop("test.shell", null, "profile", "disabled");
    const item = await first.open();
    await first.keep(item);
    first.quit();
    const next = desktop("test.shell", null, "profile", "error");
    await expect(next.resume()).rejects.toMatchObject({
      code: "PTY_ACCOUNT",
      cause: expect.objectContaining({ message: "account read failed" }),
    });
    expect(next.start).not.toHaveBeenCalled();
    expect(await records()).toHaveLength(1);
    const signedOut = desktop("test.shell", null);
    await signedOut.retention.initialize();
    await dead(item.pid!);
    expect(await records()).toEqual([]);
  },
  10_000,
);

windows.each([
  { mode: "pipe" },
  { lifetime: "request" },
  { scope: "project" },
  { timeoutMs: 1000 },
])(
  "never creates a retained worker for unsupported parameters %#",
  async (options) => {
    const f = desktop();
    await expect(f.open(options)).rejects.toThrow("local session");
    expect(f.start).not.toHaveBeenCalled();
  },
);
