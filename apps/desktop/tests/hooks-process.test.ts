import { ResourceLifetime } from "@anypal/plugin-host";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("node-pty", () => ({ spawn: vi.fn() }));
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { PluginContext } from "@anypal/contracts";
import { processCommandFixture } from "./process-command-fixture";
import { builtPlugin } from "./built-plugin";
import { startProcess } from "../src/main/processes/process-adapter";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});
async function fixture(nodeShell = false) {
  const workspacePath = await mkdtemp(join(tmpdir(), "pal-hook-pipe-"));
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
  const { api } = processCommandFixture(
    lifetime.signal,
    "pal.hooks",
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
  const execute = vi.fn((id: string, input: unknown) =>
    api.command!(context).execute(id, input),
  );
  const context = {
    projectId: "project",
    sessionId: "session",
    runId: "run",
    workspacePath,
    signal: lifetime.signal,
  };
  const plugin = await builtPlugin("hooks");
  const contributions = await plugin.module.activate({
    lifetime: new ResourceLifetime(),
    ...api,
    command: () => ({ execute }),
    pluginId: "pal.hooks",
    signal: lifetime.signal,
    storagePath: join(workspacePath, "hook-data"),
    grantedPermissions: new Set(plugin.source.manifest.permissions),
  } as PluginContext);
  if (!contributions) throw new Error("Missing hook contributions");
  const save = contributions.commands!.find(
    (command) => command.id === "pal.hooks.save",
  )!;
  const read = contributions.commands!.find(
    (command) => command.id === "pal.hooks.read",
  )!;
  const beforePrompt = contributions.runHooks![0]!.beforePrompt!;
  const run = async (
    command: string,
    payload: { content: string },
    timeoutMs = 5000,
  ) => {
    await save.run(
      {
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
      },
      { context } as never,
    );
    const message = await beforePrompt({
      ...context,
      content: payload.content,
      queued: false,
    });
    const snapshot = (await read.run({ scope: "global" }, {
      context,
    } as never)) as { records: { exitCode: number | null; outcome: string }[] };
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
      f.execute.mock.calls.filter(([id]) => id === "pal.process.send-input"),
    ).toHaveLength(1);
    expect(
      f.execute.mock.calls.some(
        ([id]) =>
          id === "pal.process.write" || id === "pal.process.close-stdin",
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
          (_result, i) => f.execute.mock.calls[i]?.[0] === "pal.process.read",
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
