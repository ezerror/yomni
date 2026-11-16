import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import {
  AgentSupportClient,
  AGENT_SUPPORT_HOOKS_CONTRACT,
} from "@yomni/plugin-sdk/agent-support";
import { builtOwnerSource } from "../../../tools/test-fixtures/agent-tools-runtime";
import { ProcessCommandService } from "../src/main/processes/process-command-service";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("node-pty", () => ({ spawn: vi.fn() }));
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { PluginContext } from "@yomni/contracts";
import { startProcess } from "../src/main/processes/process-adapter";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});
async function fixture(nodeShell = false) {
  const workspacePath = await mkdtemp(join(tmpdir(), "yomni-hook-pipe-"));
  const lifetime = new AbortController();
  let observedOutput!: () => void;
  const output = new Promise<void>((resolve) => {
    observedOutput = resolve;
  });
  cleanup.push(async () => {
    lifetime.abort();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await rm(workspacePath, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(workspacePath, owner),
  );
  cleanup.push(() => runtime.close());
  const processes = new ProcessCommandService(
    runtime,
    () => lifetime.signal,
    nodeShell
      ? (input, events) =>
          startProcess(
            {
              ...input,
              executable: process.execPath,
              args: ["-e", input.args!.at(-1)!],
              env: { ...input.env, ELECTRON_RUN_AS_NODE: "1" },
            },
            {
              ...events,
              output: (stream, data) => {
                events.output(stream, data);
                observedOutput();
              },
            },
          )
      : undefined,
  );
  processes.register();
  const execute = vi.fn(
    (_id: string, _input: unknown, operation: () => Promise<unknown>) =>
      operation(),
  );
  const invoke = runtime.commands.executeBound.bind(runtime.commands);
  vi.spyOn(runtime.commands, "executeBound").mockImplementation(
    (owner, id, input, ...args) => {
      return execute(id, input, () => invoke(owner, id, input, ...args));
    },
  );
  const context = {
    projectId: "project",
    sessionId: "session",
    runId: "run",
    workspacePath,
    signal: lifetime.signal,
  };
  let actor!: PluginContext;
  runtime.add(builtOwnerSource("hooks"));
  runtime.add(builtOwnerSource("agent-support"));
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.hook-runner",
      name: "Hook consumer",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.agent-support.intercept"],
      declarations: {},
      consumes: { hooks: { ...AGENT_SUPPORT_HOOKS_CONTRACT, autoBind: true } },
    }),
    load: async () => ({
      activate: async (host) => {
        actor = host;
        return {};
      },
    }),
  });
  await runtime.reconcile(
    new Set(["yomni.hooks", "yomni.agent-support", "example.hook-runner"]),
  );
  expect(
    runtime
      .list()
      .filter((row) => row.state !== "active")
      .map((row) => ({ id: row.manifest.id, error: row.error })),
  ).toEqual([]);
  const support = new AgentSupportClient(
    { hooks: actor.services!.hooks! },
    {
      projectId: context.projectId,
      sessionId: context.sessionId,
      signal: lifetime.signal,
    },
  );
  const invokeSettings = (id: string, input: unknown) =>
    runtime.commands.executeBound(
      "yomni.hooks",
      id,
      input,
      context,
      { id: "yomni.hooks.settings", locale: "en", sessionId: context.sessionId },
      [id],
    );
  const run = async (
    command: string,
    payload: { content: string },
    timeoutMs = 5000,
  ) => {
    await invokeSettings("yomni.hooks.save", {
      scope: "global",
      revision: 0,
      rules: [
        {
          id: "check",
          name: "Check",
          event: "beforePrompt",
          command,
          enabled: true,
          timeoutMs,
        },
      ],
    });
    const { signal: _signal, ...bound } = context;
    const decision = await support.beforePrompt({
      ...bound,
      content: payload.content,
      queued: false,
    });
    const message = decision.allowed ? undefined : decision.reason;
    const snapshot = (await invokeSettings("yomni.hooks.read", {
      scope: "global",
    })) as { records: { exitCode: number | null; outcome: string }[] };
    return { message, record: snapshot.records[0]! };
  };
  return {
    run,
    execute,
    cancel: () => lifetime.abort(new Error("Hook cancelled")),
    output,
  };
}

it.each([70_000, 1_000_000])(
  "delivers a %i-character event to a real hook with one input call",
  async (size) => {
    const f = await fixture();
    const payload = {
      event: "beforePrompt",
      content: "x".repeat(size - 4) + "🌏中文",
    };
    const digest = createHash("sha256").update(payload.content).digest("hex");
    const command =
      process.platform === "win32"
        ? `[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); $json=[Console]::In.ReadToEnd() | ConvertFrom-Json; $bytes=[Text.Encoding]::UTF8.GetBytes($json.content); $hash=([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes))).Replace('-','').ToLowerInvariant(); if($hash -ne '${digest}'){exit 2}; [Console]::Out.Write('ok'); exit 0`
        : `test "$(node -e 'let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>process.stdout.write(require("node:crypto").createHash("sha256").update(JSON.parse(s).content).digest("hex")));')" = '${digest}' || exit 2; printf ok`;
    const result = await f.run(command, payload);
    expect(result.message).toBeUndefined();
    expect(result.record).toMatchObject({ exitCode: 0, outcome: "passed" });
    expect(
      f.execute.mock.calls.filter(([id]) => id === "yomni.process.send-input"),
    ).toHaveLength(1);
    expect(
      f.execute.mock.calls.some(
        ([id]) =>
          id === "yomni.process.write" || id === "yomni.process.close-stdin",
      ),
    ).toBe(false);
  },
);

it.each([0, 2])(
  "preserves an early hook exit %i even if it ignores a large event",
  async (code) => {
    const f = await fixture();
    const result = await f.run(`exit ${code}`, {
      content: "x".repeat(1_000_000),
    });
    expect(result.record).toMatchObject({
      exitCode: code,
      outcome: code === 0 ? "passed" : "blocked",
    });
    if (code === 0) expect(result.message).toBeUndefined();
    else expect(result.message).toContain("阻止了操作");
  },
);

it("still times out after diagnostics and an early stdin close", async () => {
  const f = await fixture(true);
  const result = await f.run(
    "process.stdout.write('diagnostic\\n');process.stdin.destroy();setInterval(()=>{},1000)",
    { content: "x".repeat(1_000_000) },
    750,
  );
  expect(result.message).toContain("执行超时");
  expect(result.message).toContain("diagnostic");
  expect(result.record.outcome).toBe("blocked");
});

it("can cancel a hook after diagnostics and an early stdin close", async () => {
  const f = await fixture(true);
  const running = f.run(
    "process.stdout.write('diagnostic\\n');process.stdin.destroy();setInterval(()=>{},1000)",
    { content: "x".repeat(1_000_000) },
  );
  const settled = running.then(
    () => undefined,
    (error) => error,
  );
  try {
    await f.output;
    f.cancel();
    expect(await settled).toMatchObject({ message: "Hook cancelled" });
  } finally {
    f.cancel();
    await settled;
  }
});

it("retains the output cap after an early stdin close", async () => {
  const f = await fixture(true);
  await expect(
    f.run(
      "process.stdout.write('x'.repeat(70000));process.stdin.destroy();setTimeout(()=>process.exit(0),200)",
      { content: "x".repeat(1_000_000) },
    ),
  ).rejects.toThrow("钩子输出超出限制");
});

it("reports the configured timeout while a hook is not reading its large input", async () => {
  const f = await fixture();
  const command =
    process.platform === "win32" ? "Start-Sleep -Seconds 30" : "sleep 30";
  const result = await f.run(command, { content: "x".repeat(1_000_000) }, 250);
  expect(result.message).toContain("执行超时");
  expect(result.record.outcome).toBe("blocked");
});

it.each([0, 2])(
  "preserves delayed exit %i after diagnostics and an early stdin close",
  async (code) => {
    // No wrapper shell retains a duplicate of fd 0: exercise the actual pipe closure.
    const f = await fixture(true);
    const result = await f.run(
      `process.stdout.write('diagnostic\\n');process.stdin.destroy();setTimeout(()=>process.exit(${code}),200)`,
      { content: "x".repeat(1_000_000) },
    );
    expect(result.record).toMatchObject({
      exitCode: code,
      outcome: code === 0 ? "passed" : "blocked",
    });
    if (code === 0) expect(result.message).toBeUndefined();
    else expect(result.message).toContain("diagnostic");
    const reads = (await Promise.all(
      f.execute.mock.results
        .filter(
          (_result, i) => f.execute.mock.calls[i]?.[0] === "yomni.process.read",
        )
        .map((result) => result.value),
    )) as { chunks: { data: string }[] }[];
    expect(
      reads
        .flatMap((read) => read.chunks)
        .map((chunk) => chunk.data)
        .join(""),
    ).toBe("diagnostic\n");
  },
);
