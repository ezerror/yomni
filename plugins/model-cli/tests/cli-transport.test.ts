import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import type {
  AgentConnection,
  AgentEvent,
  ModelRequest,
} from "@yomni/contracts";
import { CodexRpc } from "../src/adapters/codex-rpc";
import { AcpAdapter } from "../src/adapters/acp-adapter";
import { AcpRuntime } from "../src/protocols/acp-runtime";
import type { ThreadBinding } from "../src/adapter";
import { StdioRpc } from "../src/transport/stdio-rpc";
import { workspaceUri } from "@yomni/plugin-sdk/workspace-path";
import { installRemoteWorkspaceTransport } from "@yomni/plugin-sdk/workspace-transport";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { AcpJsonRpcPeer } from "../src/transport/acp/acp-json-rpc-peer";
import type { ChildProcess } from "node:child_process";
import { spawnCli, resolveLaunch } from "../src/transport/launch";
import { discoverClis, discoveryEnvironment, findCli, withCliVersion } from "../src/discovery";

it.each([true, false])("answers an in-flight duplicate ACP form once (same chunk %s)", async together => {
  const input = new PassThrough();
  const output = new PassThrough();
  let answer!: () => void;
  const result = new Promise<void>(resolve => { answer = resolve; });
  const onRequest = vi.fn(() => result);
  const onDiagnostic = vi.fn();
  const peer = new AcpJsonRpcPeer(input, output, { onRequest, onDiagnostic });
  const frame = JSON.stringify({ jsonrpc: "2.0", id: "form", method: "elicitation/create", params: {} }) + "\n";
  try {
    if (together) input.write(frame + frame);
    else {
      input.write(frame);
      await new Promise(resolve => setImmediate(resolve));
      input.write(frame);
    }
    await new Promise(resolve => setImmediate(resolve));
    expect(onRequest).toHaveBeenCalledTimes(1);
    expect(onDiagnostic).toHaveBeenCalledWith(expect.stringContaining("duplicate"));
    answer();
    await new Promise(resolve => setImmediate(resolve));
    expect(JSON.parse(output.read().toString())).toEqual({ jsonrpc: "2.0", id: "form", result: null });
  } finally {
    peer.close();
  }
});

it("ignores npm-script dependency bins when discovering an installed CLI", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-discovery-"));
  const dependencyBin = join(root, "node_modules", ".bin");
  const externalBin = join(root, "installed");
  const command = "yomni-discovery-fixture";
  const dependency = join(dependencyBin, command);
  const installed = join(externalBin, command);
  try {
    await mkdir(dependencyBin, { recursive: true });
    await mkdir(externalBin);
    await writeFile(dependency, "");
    await writeFile(installed, "");
    const env = await discoveryEnvironment({
      PATH: [dependencyBin, externalBin].join(delimiter),
      npm_lifecycle_event: "dev",
    });
    expect(findCli("fixture", command, env).executable).toBe(installed);
    expect(findCli("fixture", dependency, env).executable).toBe(dependency);
    await rm(installed);
    expect(findCli("fixture", command, env).executable).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("inspects and runs a real ACP subprocess with interleaved replies and client requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-acp-peer-"));
  const entry = join(root, "peer.cjs");
  try {
    await writeFile(
      entry,
      `
      const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n');
      const session = { sessionId: 'fixture', models: { availableModels: [{ modelId: 'fixture-model', name: 'Fixture model' }] } };
      let sessionRequest, promptRequest, clientActions;
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method, params, result, error } = JSON.parse(line);
        if (method === 'initialize') {
          clientActions = params.clientCapabilities.terminal;
          process.stdout.write('Preparing local test agent\\n');
          send({ id: String(id), result: { protocolVersion: 99 } });
          send({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } });
        } else if (method === 'session/new') {
          sessionRequest = id;
          if (clientActions) send({ id, result: session });
          else send({ id: null, method: 'session/request_permission', params: {} });
        } else if (id === null && error?.code === -32601) {
          send({ id: sessionRequest, result: session });
        } else if (method === 'session/set_model') {
          send({ id, result: {} });
        } else if (method === 'session/prompt') {
          if (params.prompt[0].text !== 'user: Check ACP') {
            send({ id, error: { code: -32602, message: 'Unexpected conversation text' } });
            return;
          }
          promptRequest = id;
          send({ id: 'permission', method: 'session/request_permission', params: { sessionId: 'fixture', toolCall: { title: 'Update fixture' }, options: [{ optionId: 'reject', kind: 'reject_once' }] } });
        } else if (id === 'permission' && result?.outcome?.optionId === 'reject') {
          send({ method: 'session/update', params: { sessionId: 'fixture', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fixture unchanged.' } } } });
          send({ id: promptRequest, result: { stopReason: 'end_turn' } });
        }
      });
    `,
    );
    const adapter = new AcpAdapter(
      {
        id: "custom-acp",
        name: "Fixture ACP",
        executable: process.execPath,
        args: [],
        providerId: "fixture",
      },
      root,
    );
    const connection: AgentConnection = {
      id: "fixture",
      adapterId: "custom-acp",
      name: "Fixture ACP",
      executable: process.execPath,
      launchArgs: [entry],
      authentication: "cli",
      enabled: true,
      models: ["fixture-model"],
      updatedAt: "2026-01-01T00:00:00Z",
    };
    await expect(adapter.inspect(connection)).resolves.toMatchObject({
      connected: true,
      models: [{ id: "fixture-model", images: true }],
    });
    const sessionId = "acp-fixture-chat" as ModelRequest["sessionId"];
    const signal = AbortSignal.timeout(3500);
    const approve = vi.fn(async () => false);
    const save = vi.fn(async () => {});
    const runtime = adapter.runtime(
      connection,
      {
        projectId: "fixture-project",
        sessionId,
        content: "Check ACP",
        selection: {
          profileId: "fixture",
          model: "fixture-model",
          reasoningEffort: "none",
        },
      },
      { approve, save, load: async () => undefined },
    );
    const events: AgentEvent[] = [];
    for await (const event of runtime.run({
      sessionId,
      runId: "acp-fixture-run" as ModelRequest["runId"],
      workspacePath: root,
      signal,
      tools: [],
      messages: [
        {
          id: "fixture-user",
          role: "user",
          content: "Check ACP",
          createdAt: "",
        },
      ],
    }))
      events.push(event);
    expect(approve).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledTimes(2);
    expect(events).toEqual([
      { type: "text-delta", text: "Fixture unchanged." },
      { type: "completed" },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("discovers notification-only models and keeps each model's own effort menu across a real ACP pipe", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-acp-options-"));
  const entry = join(root, "options.cjs");
  try {
    await writeFile(entry, `
      const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\\n");
      const menu = (sessionId, configOptions) => send({
        method: "session/update", params: { sessionId, update: { sessionUpdate: "config_option_update", configOptions } }
      });
      const models = { id: "model", type: "select", options: ["a", "b", "c"].map(value => ({value, name: value})) };
      require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
        const { id, method, params } = JSON.parse(line);
        if (method === "initialize") return send({ id, result: { protocolVersion: 1 } });
        if (method === "session/new") {
          menu("probe", [models]);
          menu("other", []);
          return send({ id, result: { sessionId: "probe" } });
        }
        if (method === "session/set_config_option" && params.configId === "model" && params.sessionId === "probe") {
          const values = { a: ["low", "medium", "high", "max"], b: [], c: ["low", "high"] }[params.value];
          const effort = { id: "effort", type: "select", category: "thought_level",
            options: values.map(value => ({ value, name: value })) };
          menu("probe", values.length ? [models, effort] : [models]);
          menu("other", []);
          return send({ id, result: {} });
        }
        send({ id, error: { code: -32601, message: "unexpected request" } });
      });
    `);
    const adapter = new AcpAdapter({
      id: "custom-acp", name: "ACP", providerId: "fixture", executable: process.execPath, args: [],
    }, root);
    const report = await adapter.inspect({
      id: "fixture", adapterId: "custom-acp", name: "ACP", executable: process.execPath,
      launchArgs: [entry], authentication: "cli", enabled: true, models: ["a"], updatedAt: "",
    });
    expect(report.models.map(model => [model.id, model.reasoningOptions?.map(option => option.id)]))
      .toEqual([["a", ["low", "medium", "high", "max"]], ["b", []], ["c", ["low", "high"]]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("waits for a delayed ACP cancellation receipt across child process restarts", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-acp-edit-"));
  const entry = join(root, "peer.cjs");
  try {
    await writeFile(entry, `
      let prompt;
      const send = data => process.stdout.write(JSON.stringify({jsonrpc:"2.0", ...data}) + '\\n');
      require("node:readline").createInterface({input:process.stdin}).on("line", line => {
        const {id,method,params} = JSON.parse(line);
        if (method === "initialize")
          send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
        else if (method === "session/new") send({id,result:{sessionId:String(process.pid)}});
        else if (method === "session/cancel")
          setTimeout(() => send({id:prompt,result:{stopReason:"cancelled"}}), 30);
        else if (method === "session/prompt") {
          prompt = id;
          const text = params.prompt[0].text;
          send({method:"session/update",params:{sessionId:params.sessionId,
            update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text}}}});
          if (text === "edited") send({id,result:{stopReason:"end_turn"}});
        } else if (method === "session/set_model") send({id,result:{}});
        else send({id,error:{code:-32601,message:"unexpected request"}});
      });
    `);
    const controller = new AbortController();
    const saves: ThreadBinding[] = [];
    const runtime = new AcpRuntime(
      () => new StdioRpc(process.execPath, [entry]),
      {
        load: async () => saves.at(-1),
        save: async (_, binding) => { saves.push(binding); },
        approve: async () => false,
      },
      { profileId: "fixture", model: "fixture-model", reasoningEffort: "none" },
    );
    const run = async (edit: boolean) => {
      const text: string[] = [];
      for await (const event of runtime.run({
        sessionId: "chat" as ModelRequest["sessionId"],
        runId: (edit ? "retry" : "start") as ModelRequest["runId"],
        workspacePath: root,
        tools: [],
        signal: edit ? AbortSignal.timeout(3500) : AbortSignal.any([controller.signal, AbortSignal.timeout(3500)]),
        messages: [{
          id: edit ? "new" : "old", role: "user", createdAt: "",
          content: edit ? "edited" : "original",
          ...(edit ? { previousLinkIds: ["old"] } : {}),
        }],
      })) {
        if (event.type !== "text-delta") continue;
        text.push(event.text);
        if (!edit) controller.abort();
      }
      return text;
    };
    await expect(run(false)).rejects.toThrow();
    expect(controller.signal.aborted).toBe(true);
    expect(saves.at(-1)?.pending).toBeUndefined();
    expect(await run(true)).toEqual(["edited"]);
    expect(saves.map(({ lastMessageId }) => lastMessageId)).toEqual(["old", "old", "new", "new"]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 10_000);

it("performs stdio RPC against a real child and rejects disconnected requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-rpc-"));
  let rpc: StdioRpc | undefined;
  try {
    const path = join(root, "fixture.cjs");
    await writeFile(
      path,
      `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.method==='quit')process.exit(0);else process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{version:m.jsonrpc,value:m.params.value}})+'\\n')})`,
    );
    rpc = new StdioRpc(process.execPath, [path]);
    expect(await rpc.request("echo", { value: "hello" })).toEqual({
      version: "2.0",
      value: "hello",
    });
    await expect(rpc.request("quit")).rejects.toThrow("disconnected");
  } finally {
    rpc?.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("decodes a multibyte path across separate JSONL writes", async () => {
  const code = `
    require('node:readline').createInterface({ input: process.stdin }).once('line', line => {
      const { id } = JSON.parse(line);
      const data = Buffer.from(JSON.stringify({ id, result: 'C:/rené/钩子.json' }) + '\\n');
      const split = data.indexOf(0xc3) + 1;
      process.stdout.write(data.subarray(0, split), () => {
        setTimeout(() => process.stdout.write(data.subarray(split)), 30);
      });
    });
  `;
  const rpc = new StdioRpc(process.execPath, ["-e", code]);
  try {
    await expect(rpc.request("test/hookPath")).resolves.toBe("C:/rené/钩子.json");
  } finally {
    rpc.close();
    await rpc.waitForExit();
  }
});

it("rejects a hung request at its deadline and closes its child on disposal", async () => {
  const code = `
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line);
      if (method === 'test/pid') process.stdout.write(JSON.stringify({ id, result: process.pid }) + '\\n');
    });
  `;
  const rpc = new StdioRpc(process.execPath, ["-e", code]);
  let pid: number;
  try {
    pid = await rpc.request<number>("test/pid");
    await expect(rpc.request("test/hang", {}, 100)).rejects.toThrow(
      "CLI request timed out: test/hang",
    );
  } finally {
    rpc.close();
    await rpc.waitForExit();
  }
  expect(() => process.kill(pid, 0)).toThrow();
});
it.each(["thread/start", "thread/resume", "turn/start"])(
  "keeps a second private CLI alive while closing a timed-out %s and its background command", async method => {
    const code = `
      const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 12000)"],
        { windowsHide: true, stdio: "ignore" });
      const send = value => process.stdout.write(JSON.stringify(value) + "\\n");
      let delayed;
      require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
        const { id, method } = JSON.parse(line);
        if (method === "check") return send({ id, result: [process.pid, child.pid] });
        if (method === "release") {
          send({ id: delayed, result: { thread: { id: "discard" }, turn: { id: "past" } } });
          return send({ id, result: { thread: { id: "keep" } } });
        }
        delayed = id;
      });
    `;
    const a = new StdioRpc(process.execPath, ["-e", code], false);
    const b = new StdioRpc(process.execPath, ["-e", code], false);
    const observed = vi.fn();
    a.subscribe(observed);
    const alive = (pid: number) => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    try {
      const first = await a.request<number[]>("check");
      const second = await b.request<number[]>("check");
      expect(first.every(alive)).toBe(true);
      expect(second.every(alive)).toBe(true);
      await expect(a.request(method, {}, 60)).rejects.toThrow("CLI request timed out: " + method);
      expect(await a.request("release")).toEqual({ thread: { id: "keep" } });
      expect(observed).not.toHaveBeenCalled();
      a.close();
      await a.processClosed;
      await vi.waitFor(() => expect(first.some(alive)).toBe(false), { timeout: 2500 });
      expect(second.every(alive)).toBe(true);
      expect(await b.request("check")).toEqual(second);
      expect(observed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "connection/closed" }));
      b.close();
      await b.processClosed;
      await vi.waitFor(() => expect(second.some(alive)).toBe(false), { timeout: 2500 });
    } finally {
      a.close(); b.close();
      await Promise.all([a.waitForExit(), b.waitForExit()]);
    }
  }, 10_000,
);

it("keeps the Windows desktop launch marker out of the independent Codex server", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-codex-env-"));
  const marker = "Codex_Windows_Registered_Core";
  const home = join(root, "codex-home");
  vi.stubEnv(marker, "1");
  let rpc: CodexRpc | undefined;
  try {
    const path = join(root, "codex-fixture.cjs");
    await writeFile(path, `
      require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
        const message = JSON.parse(line);
        if (!message.id) return;
        process.stdout.write(JSON.stringify({
          id: message.id,
          result: {
            inheritedMarker: Object.keys(process.env).some((key) =>
              key.toUpperCase() === "CODEX_WINDOWS_REGISTERED_CORE"),
            home: process.env.CODEX_HOME
          }
        }) + "\\n");
      });
    `);
    rpc = new CodexRpc(path, home);
    expect(await rpc.request("test/environment", {})).toEqual({
      inheritedMarker: process.platform !== "win32",
      home,
    });
    expect(process.env[marker]).toBe("1");
  } finally {
    rpc?.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
it("resolves npm wrappers without executing a shell", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-shim-"));
  try {
    const script = join(root, "entry.js");
    const shim = join(root, "cli.cmd");
    await writeFile(script, "");
    await writeFile(shim, '@"node" "%dp0%\\entry.js" %*');
    const launch = resolveLaunch(shim);
    expect(launch.args).toEqual([script]);
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBe("1");
    const extensionless = join(root, "entry");
    await writeFile(extensionless, "#!/usr/bin/env node\n");
    await writeFile(shim, '@"node" "%dp0%\\entry" %*');
    expect(resolveLaunch(shim).args).toEqual([extensionless]);
    if (process.platform === "win32") {
      const bin = join(root, "node_modules", "example-cli", "bin");
      const native = join(bin, "entry.exe");
      await mkdir(bin, { recursive: true });
      await writeFile(native, "");
      await writeFile(shim, '@"%dp0%\\node_modules\\example-cli\\bin\\entry.exe" %*');
      expect(resolveLaunch(shim)).toMatchObject({ executable: native, args: [] });
    }
    await writeFile(shim, "@echo unexpected wrapper");
    expect(() => resolveLaunch(shim)).toThrow("Unsupported CLI wrapper");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("finds Codex Desktop's versioned binary outside PATH", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-codex-desktop-"));
  try {
    const bin = join(root, "OpenAI", "Codex", "bin", "version-id");
    await mkdir(bin, { recursive: true });
    const executable = join(bin, "codex.exe");
    await writeFile(executable, "");
    expect(
      resolveLaunch("codex", { PATH: "", LOCALAPPDATA: root }).executable,
    ).toBe(executable);
    const programs = join(root, "Programs", "OpenAI", "Codex", "bin");
    await mkdir(programs, { recursive: true });
    const installed = join(programs, "codex.exe");
    await writeFile(installed, "");
    expect(
      resolveLaunch("codex", { PATH: "", LOCALAPPDATA: root }).executable,
    ).toBe(installed);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it.skipIf(process.platform !== "win32")("prefers a complete automatically discovered Codex installation and honors explicit paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-codex-sandbox-bundle-"));
  try {
    const first = join(root, "first");
    const complete = join(root, "complete");
    await mkdir(first);
    await mkdir(complete);
    const bare = join(first, "codex.exe");
    const bundled = join(complete, "codex.exe");
    await Promise.all([
      writeFile(bare, ""),
      writeFile(bundled, ""),
      writeFile(join(complete, "codex-windows-sandbox-setup.exe"), ""),
      writeFile(join(complete, "codex-command-runner.exe"), ""),
    ]);
    const env = { PATH: `${first};${complete}`, LOCALAPPDATA: root };
    expect(findCli("codex", "codex", env).executable).toBe(bundled);
    expect(findCli("codex", bare, env).executable).toBe(bare);
    expect(findCli("codex", "codex", { ...env, PATH: first }).executable).toBe(bare);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("scans past a broken wrapper to a working CLI", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-cli-scan-"));
  try {
    const broken = join(root, "broken");
    const working = join(root, "working");
    await mkdir(broken);
    await mkdir(working);
    await writeFile(join(broken, "fixture.cmd"), "@echo broken");
    await writeFile(
      join(working, "fixture.cmd"),
      '@"node" "%dp0%\\entry.js" %*',
    );
    await writeFile(join(working, "entry.js"), 'console.log("fixture 1.2.3")');
    const env = { PATH: `${broken};${working}`, LOCALAPPDATA: root, APPDATA: root };
    const [installation] = discoverClis(
      [{ id: "fixture", executable: "fixture" } as never], env,
    );
    expect(installation?.executable).toBe(join(working, "entry.js"));
    expect((await withCliVersion(installation!, env)).version).toBe("fixture 1.2.3");
    await writeFile(join(working, "entry.js"), "process.exit(1)");
    expect(await withCliVersion(installation!, env)).toEqual(installation);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("finds a CLI installed under a Windows fnm Node version", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-fnm-scan-"));
  try {
    const install = join(
      root,
      "fnm",
      "node-versions",
      "v22.1.0",
      "installation",
    );
    await mkdir(install, { recursive: true });
    const shim = join(install, "kimi.cmd");
    const entry = join(install, "entry.js");
    await writeFile(shim, '@"node" "%dp0%\\entry.js" %*');
    await writeFile(entry, "");
    expect(
      resolveLaunch("kimi", {
        PATH: "",
        LOCALAPPDATA: root,
        APPDATA: root,
      }).args,
    ).toEqual([entry]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not fall back to a local CLI when the SSH workspace transport is missing", () => {
  expect(() =>
    spawnCli("codex", [], { cwd: workspaceUri("test", "/project") }),
  ).toThrow("Enable an SSH workspace provider");
});

it("keeps native CLI stdio in the bound remote directory without sending the desktop environment", () => {
  const child = new EventEmitter() as ChildProcess;
  const spawn = vi.fn(() => child);
  const remove = installRemoteWorkspaceTransport({
    spawn,
    file: vi.fn(),
    pty: vi.fn(),
  });
  const cwd = workspaceUri("fixture", "/project with spaces");
  try {
    expect(spawnCli("codex", ["app-server"], { cwd, env: { OPENAI_API_KEY: "desktop-only" } })).toBe(child);
    expect(spawn).toHaveBeenCalledWith(
      "sh",
      ["-c", expect.any(String), "yomni-cli", "codex", "app-server"],
      { cwd, stdio: "pipe" },
    );
  } finally {
    remove();
  }
});
