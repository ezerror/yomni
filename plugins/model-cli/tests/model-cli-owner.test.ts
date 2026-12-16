import { afterEach, describe, expect, it, vi } from "vitest";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import {
  PluginRuntime,
  parsePluginManifest,
  type PluginSource,
} from "@yomni/plugin-host";
import { __bindPluginModule } from "@yomni/plugin-sdk";
import {
  ModelCliClient,
  modelCliRuntime,
  ModelConnectionTasksClient,
} from "@yomni/plugin-sdk/model-cli";
import { ModelProfilesClient } from "@yomni/plugin-sdk/model-profiles";
import { AGENT_HARNESS_CONTRACT, AGENT_RUNTIME_CONTRACT, type AgentRunInvocation } from "@yomni/contracts";
import {
  MODEL_CLI_CATALOG_CONTRACT,
  MODEL_CLI_OPERATIONS_CONTRACT,
  MODEL_CLI_RUNTIME_CONTRACT,
  MODEL_CONNECTION_TASKS_CONTRACT,
} from "@yomni/contracts/model-cli";
import type { PluginContext, PluginModule } from "@yomni/contracts/plugin";
import {
  RESOURCE_PROCESS_INVENTORY_CONTRACT,
  RESOURCE_PROCESS_INVENTORY_READ,
} from "@yomni/contracts/resource-usage";
import type {
  ChatMessage,
  ModelRequest,
  SessionId,
  RunId,
  StartRunInput,
} from "@yomni/contracts";
import { activate } from "../src/index";
import { AgentInstallation } from "../src/agent-installation";
import { ConnectionService } from "../src/connection-service";
import * as bindingFiles from "../src/atomic-json";
import pkg from "../package.json";
import manifest from "../yomni-manifest.json";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function builtSource(name: string): Promise<PluginSource> {
  const root = fileURLToPath(new URL(`../../${name}/`, import.meta.url));
  const description = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  const declaration = JSON.parse(
    await readFile(join(root, "yomni-manifest.json"), "utf8"),
  );
  return {
    manifest: parsePluginManifest({
      id: description.yomni.id,
      name: description.name,
      version: description.version,
      apiVersion: description.yomni.apiVersion,
      main: description.exports,
      ...declaration,
    }),
    load: async () => {
      const require = createRequire(join(root, "package.json"));
      const entry = require.resolve(join(root, description.exports));
      delete require.cache[entry];
      return require(entry) as PluginModule;
    },
  };
}
async function fixture(root?: string, options: { spawn?: boolean } = {}) {
  root ??= await mkdtemp(join(tmpdir(), "yomni-cli-owner-"));
  const directory = root;
  const enabled = new Set([
    "yomni.models",
    "yomni.conversations",
    "yomni.model-cli",
    "yomni.agent-tools",
    "example.cli-consumer",
    "example.image-codec",
    "example.shell",
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(directory, id),
  );
  cleanup.push(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });
  runtime.add(await builtSource("models"));
  runtime.add(await builtSource("conversations"));
  runtime.add({
    resourcePath: fileURLToPath(new URL("../", import.meta.url)),
    manifest: parsePluginManifest({
      id: pkg.yomni.id,
      name: pkg.name,
      version: pkg.version,
      apiVersion: pkg.yomni.apiVersion,
      main: "embedded",
      ...manifest,
    }),
    load: async () => __bindPluginModule({ activate }),
  });
  let pending:
    | { input: unknown; signal: AbortSignal; allow(value: boolean): void }
    | undefined;
  const decoder = vi.fn(async () => ({ empty: false, width: 1, height: 1 }));
  const openExternal = vi.fn(async () => {});
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.shell",
      name: "Shell fixture",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.process.spawn"],
      declarations: {},
      provides: {
        "example.shell.browser": {
          contract: "yomni.platform.shell",
          apiVersion: 1,
        },
      },
    }),
    load: async () =>
      __bindPluginModule({
        activate: async () => ({
          services: {
            "example.shell.browser": {
              contract: "yomni.platform.shell",
              apiVersion: 1,
              methods: {
                openExternal: {
                  requiredPermissions: ["yomni.process.spawn"],
                  call: openExternal,
                },
              },
            },
          },
        }),
      }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.image-codec",
      name: "Image codec fixture",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.fs.read"],
      declarations: {},
      provides: {
        "example.image-codec.inspect": {
          contract: "yomni.platform.image-codec",
          apiVersion: 1,
        },
      },
    }),
    load: async () =>
      __bindPluginModule({
        activate: async () => ({
          services: {
            "example.image-codec.inspect": {
              contract: "yomni.platform.image-codec",
              apiVersion: 1,
              methods: {
                inspect: {
                  requiredPermissions: ["yomni.fs.read"],
                  call: decoder,
                },
              },
            },
          },
        }),
      }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "yomni.agent-tools",
      name: "Approval UI fixture",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.agent-tools.execute"],
      declarations: {
        provides: {
          permissions: [
            {
              id: "yomni.agent-tools.execute",
              title: "Use approval UI",
              description: "Request action approval",
              scope: "global",
            },
          ],
        },
      },
      provides: {
        "yomni.agent-tools.approvals": {
          contract: "yomni.agent-tools.approvals",
          apiVersion: 1,
        },
      },
    }),
    load: async () =>
      __bindPluginModule({
        activate: async () => ({
          permissions: [
            {
              id: "yomni.agent-tools.execute",
              title: "Use approval UI",
              description: "Request action approval",
              scope: "global",
            },
          ],
          services: {
            "yomni.agent-tools.approvals": {
              contract: "yomni.agent-tools.approvals",
              apiVersion: 1,
              methods: {
                mode: {
                  requiredPermissions: ["yomni.agent-tools.execute"],
                  call: async () => "ask",
                },
                request: {
                  requiredPermissions: ["yomni.agent-tools.execute"],
                  call: (input, context) =>
                    new Promise<boolean>((resolve, reject) => {
                      const abort = () => reject(context.signal.reason);
                      pending = {
                        input,
                        signal: context.signal,
                        allow: (value) => {
                          context.signal.removeEventListener("abort", abort);
                          resolve(value);
                        },
                      };
                      context.signal.addEventListener("abort", abort, {
                        once: true,
                      });
                    }),
                },
              },
            },
          },
        }),
      }),
  });
  let consumer!: PluginContext,
    client!: ModelCliClient,
    models!: ModelProfilesClient;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.cli-consumer",
      name: "CLI consumer",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      permissions: [
        "yomni.model-cli.read",
        "yomni.model-cli.write",
        RESOURCE_PROCESS_INVENTORY_READ,
        "yomni.models.read",
        "yomni.models.write",
        "yomni.models.use",
        "yomni.models.generate",
        ...(options.spawn === false ? [] : ["yomni.process.spawn"]),
      ],
      declarations: {},
      consumes: {
        catalog: { ...MODEL_CLI_CATALOG_CONTRACT, autoBind: true },
        resources: { ...RESOURCE_PROCESS_INVENTORY_CONTRACT, autoBind: true },
        operations: { ...MODEL_CLI_OPERATIONS_CONTRACT, autoBind: true },
        imageTasks: {
          ...MODEL_CONNECTION_TASKS_CONTRACT,
          autoBind: true,
          optional: true,
        },
        runtime: {
          ...MODEL_CLI_RUNTIME_CONTRACT,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
        agentRuntime: {
          ...AGENT_RUNTIME_CONTRACT,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
        harnessMetadata: {
          ...AGENT_HARNESS_CONTRACT,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
        profiles: {
          contract: "yomni.models.profiles",
          apiVersion: 1,
          autoBind: true,
        },
        selection: {
          contract: "yomni.models.selection",
          apiVersion: 1,
          autoBind: true,
        },
        modelOperations: {
          contract: "yomni.models.operations",
          apiVersion: 1,
          autoBind: true,
        },
        modelCatalog: {
          contract: "yomni.models.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        endpoints: {
          contract: "yomni.models.endpoints",
          apiVersion: 1,
          autoBind: true,
        },
      },
    }),
    load: async () =>
      __bindPluginModule({
        activate: async (host) => {
          consumer = host;
          client = new ModelCliClient({
            catalog: host.services!.catalog!,
            operations: host.services!.operations!,
          });
          models = new ModelProfilesClient({
            profiles: host.services!.profiles!,
            selection: host.services!.selection!,
            operations: host.services!.modelOperations!,
            catalog: host.services!.modelCatalog!,
            endpoints: host.services!.endpoints!,
          });
        },
      }),
  });
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((entry) => entry.state !== "active")
      .map((entry) => [entry.manifest.id, entry.error]),
  ).toEqual([]);
  const script = async (mode = "complete") => {
    const path = join(directory, mode + ".cjs");
    await copyFile(
      fileURLToPath(new URL("./fixtures/mock-codex.cjs", import.meta.url)),
      path,
    );
    return path;
  };
  const save = async (mode = "complete") =>
    client.save({
      name: "Fixture CLI",
      adapterId: "codex",
      executable: await script(mode),
      authentication: "isolated-cli",
      enabled: true,
      models: ["fixture"],
    });
  const open = async (
    id: string,
    signal = new AbortController().signal,
    session: string = randomUUID(),
    content = "Hello",
    previous: readonly ChatMessage[] = [],
    previousLinkIds?: readonly string[],
  ) => {
    await client.modelOptions(id, "fixture");
    const selection = {
      profileId: id,
      model: "fixture",
      reasoningEffort: "high" as const,
      cliReasoning: "high",
      fastMode: true,
    };
    const selected = await models.resolveSelection(selection);
    expect(selected.provider.kind).toBe("cli");
    const handle = await consumer.selectService!(
      "runtime",
      {
        provider: selected.provider.owner,
        service: selected.provider.service.id,
      },
      { signal },
    );
    const messages = [
      ...previous,
      {
        id: randomUUID(),
        role: "user" as const,
        content,
        ...(previousLinkIds ? { previousLinkIds } : {}),
        createdAt: new Date().toISOString(),
      },
    ];
    const request: ModelRequest = {
      signal,
      projectId: "project",
      sessionId: session as SessionId,
      runId: randomUUID() as RunId,
      workspacePath: directory,
      messages,
      tools: [],
    };
    return {
      stream: modelCliRuntime(handle, id, { selection } as StartRunInput).run(
        request,
      ),
      request,
      selection,
    };
  };
  const logs = async (mode = "complete") =>
    (await readFile(join(directory, mode + ".jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return {
    root: directory,
    consumer,
    runtime,
    enabled,
    client,
    models,
    open,
    save,
    logs,
    decoder,
    openExternal,
    pending: () => pending,
  };
}
async function drain(stream: AsyncIterable<unknown>) {
  const events = [];
  for await (const event of stream) events.push(event);
  return events;
}
describe("native CLI owner", () => {
  it.each([
    ["missing", "CLI_EXECUTABLE_MISSING"],
    ["exit", "CLI_SESSION_DISCONNECTED"],
    ["broken", "CLI_PROTOCOL_INVALID"],
    ["rejection", "CLI_SESSION_OPEN_FAILED"],
    ["model", "CLI_MODEL_UNAVAILABLE"],
  ])("reports a redacted CLI failure through the model service (%s)", async (mode, expected) => {
    const f = await fixture();
    const connection = await f.save("safe-failure");
    const call = await f.open(connection.id);
    if (mode === "missing") await rm(connection.executable);
    else {
      await writeFile(connection.executable, `
        require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
          const { id, method } = JSON.parse(line);
          if (id === undefined) return;
          require("node:fs").appendFileSync(__dirname + "/safe-failure.jsonl", JSON.stringify({ method }) + "\\n");
          const mode = ${JSON.stringify(mode)};
          if (mode === "exit") process.exit(23);
          if (mode === "broken") return console.log("not-json-with-private-content");
          const message = mode === "model" ? "Provider error: Model fixture is not available."
            : "boot failed: PRIVATE_FIELD=never-print-this";
          console.log(JSON.stringify({ id, error: { code: -32603, message } }));
        });
      `);
    }
    const error = await drain(call.stream).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const display = (error as Error).message;
    expect(display).toContain(expected);
    expect(display).not.toMatch(/never-print-this|PRIVATE_FIELD|not-json-with-private-content|Provider error/);
    expect(display).not.toContain(f.root);
    expect((await f.logs("safe-failure")).filter(event => event.method === "turn/start")).toHaveLength(0);
  });

  it("publishes a cancellable install task that survives its requesting view", async () => {
    const findExecutable = ConnectionService.prototype.findAgentExecutable;
    const discovery = vi.spyOn(ConnectionService.prototype, "findAgentExecutable")
      .mockImplementation(function (this: ConnectionService, command) {
        return command === "pi" ? undefined : findExecutable.call(this, command);
      });
    let taskSignal: AbortSignal | undefined;
    const installing = Promise.withResolvers<void>();
    const install = vi.spyOn(AgentInstallation.prototype, "install")
      .mockImplementation(async (_id, _executable, _env, signal, report) => {
        taskSignal = signal;
        report("installing");
        installing.resolve();
        return new Promise<string>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      });
    try {
      const f = await fixture();
      const view = new AbortController();
      const original = f.client.withScope({ signal: view.signal }).installAgent("pi", "zh-CN");
      const viewResult = original.catch((error) => error);
      // Discovery runs before a task is created. Wait for the simulated
      // installer itself, so machine load does not consume the assertion timeout.
      await Promise.race([
        installing.promise,
        original.then(() => { throw new Error("Install completed before the fixture started"); }),
      ]);
      expect(f.runtime.tasks.list()).toMatchObject([{
        title: "安装 Pi",
        scope: "plugin",
        binding: {},
        status: "running",
        progress: { completed: 0, message: "正在下载和安装" },
      }]);
      view.abort();
      expect(await viewResult).toBeInstanceOf(Error);
      expect(taskSignal?.aborted).toBe(false);

      const [task] = f.runtime.tasks.list();
      f.runtime.tasks.cancel(task!.id);
      await vi.waitFor(() => expect(f.runtime.tasks.list()).toMatchObject([{ status: "cancelled" }]));
      expect(taskSignal?.aborted).toBe(true);
      expect(install).toHaveBeenCalledOnce();
    } finally {
      install.mockRestore();
      discovery.mockRestore();
    }
  });

  it("advertises the Pi engine only while its external executable is available", async () => {
    const resolve = ConnectionService.prototype.findAgentExecutable;
    const discovery = vi.spyOn(ConnectionService.prototype, "findAgentExecutable")
      .mockImplementation(function (this: ConnectionService, command, adapterId) {
        return command.endsWith("pi-external.cjs") ? resolve.call(this, command, adapterId) : undefined;
      });
    cleanup.push(async () => { discovery.mockRestore(); });
    const f = await fixture();
    const absent = join(f.root, "pi-external.cjs");
    const { preferences } = await f.client.launchCatalog({ refresh: true });
    await f.client.saveLaunchPreferences({
      ...preferences,
      overrides: { pi: { executable: absent } },
    });
    const metadata = await f.consumer.selectService!("harnessMetadata", {
      provider: "yomni.model-cli",
      service: "yomni.model-cli.pi-harness",
    });
    const describePi = () => metadata.call("describe", {});
    await expect(describePi()).resolves.toMatchObject({ name: "Pi", available: false });

    const events = f.client.discoveryChanges({ signal: AbortSignal.timeout(8000) });
    try {
      const added = events.next();
      await writeFile(absent, "process.exit(0);\n");
      await f.client.launchCatalog({ refresh: true });
      await expect(added).resolves.toMatchObject({ done: false });
      await expect(describePi()).resolves.toMatchObject({ name: "Pi", available: true });

      const removed = events.next();
      await rm(absent);
      await f.client.launchCatalog({ refresh: true });
      await expect(removed).resolves.toMatchObject({ done: false });
      await expect(describePi()).resolves.toMatchObject({ name: "Pi", available: false });
    } finally {
      await events.return?.();
    }
  });

  it("lets the model settings contributor discover CLIs and inspect their models", async () => {
    const f = await fixture();
    const settings = new ModelCliClient({
      catalog: f.runtime.serviceHandle("yomni.models", "connections"),
      operations: f.runtime.serviceHandle(
        "yomni.models",
        "connectionOperations",
      ),
    });
    const connection = await f.save();
    const installation = {
      adapterId: "codex",
      executable: connection.executable,
    };
    await expect(settings.discover({ ...installation, version: false }))
      .resolves.toEqual([installation]);
    await expect(settings.inspect(connection.id)).resolves.toMatchObject({
      connected: true,
      models: [expect.objectContaining({ id: "fixture" })],
    });
    expect(await f.logs()).not.toHaveLength(0);
  });
  it("does not select native execution for a model-only caller without process permission", async () => {
    const f = await fixture(undefined, { spawn: false });
    const connection = await f.save();
    expect(() =>
      f.runtime.serviceHandle("example.cli-consumer", "runtime"),
    ).toThrow("Service binding unavailable");
    await expect(f.open(connection.id)).rejects.toMatchObject({
      code: "PERMISSION",
    });
    await expect(
      f.consumer.selectService!("runtime", {
        provider: "yomni.model-cli",
        service: "yomni.model-cli.runtime",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION" });
    await expect(f.client.inspect(connection.id)).rejects.toMatchObject({
      code: "PERMISSION",
    });
    await expect(f.client.login(connection.id)).rejects.toMatchObject({
      code: "PERMISSION",
    });
    await expect(f.client.discover()).rejects.toMatchObject({
      code: "PERMISSION",
    });
    await expect(
      readFile(join(f.root, "complete.jsonl")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("does not start management subprocesses through a read-only or reduced-budget call", async () => {
    const f = await fixture();
    await f.client.discover({ version: false });
    const connection = await f.save();
    for (const policy of [
      { readOnly: true },
      { permissionBudget: ["yomni.model-cli.read", "yomni.model-cli.write"] },
    ]) {
      await expect(
        f.consumer.withCallPolicy!(policy, () =>
          f.client.inspect(connection.id),
        ),
      ).rejects.toThrow();
      await expect(
        f.consumer.withCallPolicy!(policy, () => f.client.login(connection.id)),
      ).rejects.toThrow();
    }
    expect(
      await f.consumer.withCallPolicy!({ readOnly: true }, () =>
        f.client.list(),
      ),
    ).toHaveLength(1);
    await expect(
      readFile(join(f.root, "complete.jsonl")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("rejects readonly and reduced-budget native model requests before spawning", async () => {
    const f = await fixture();
    // Finish the owner's initial discovery before installing the fixture.
    // Its authorized background probe would otherwise use the very same log.
    await f.client.discover({ version: false });
    const connection = await f.save();
    await f.client.modelOptions(connection.id, "fixture");
    const before = await f.logs();
    expect(before.filter(row => row.kind === "spawn")).toHaveLength(1);
    for (const policy of [
      { readOnly: true },
      { permissionBudget: ["yomni.models.generate"] },
      { permissionBudget: ["yomni.process.spawn"] },
    ])
      await expect(
        f.consumer.withCallPolicy!(policy, async () => {
          const call = await f.open(connection.id);
          return drain(call.stream);
        }),
      ).rejects.toMatchObject({ code: "PERMISSION" });
    expect(await f.logs()).toEqual(before);
  });
  it("runs isolated native image jobs through a standard service with snapshotted bytes", async () => {
    const f = await fixture();
    const connection = await f.save("image");
    const client = new ModelConnectionTasksClient(
      f.consumer.services!.imageTasks!,
    );
    expect(await client.list()).toContainEqual(
      expect.objectContaining({
        id: connection.id,
        capabilities: ["yomni.connection.image-generation"],
      }),
    );
    const bytes = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const context = {
      projectId: "project",
      sessionId: randomUUID(),
      runId: randomUUID(),
      workspacePath: "ssh://fixture/workspace",
      signal: new AbortController().signal,
    };
    const result = await client.run(
      {
        connectionId: connection.id,
        model: "fixture",
        capability: "yomni.connection.image-generation",
        content: "Create one image",
        references: [{ bytes }],
      },
      context,
    );
    expect(result.images).toHaveLength(1);
    expect(f.decoder.mock.calls.length).toBeGreaterThanOrEqual(2);
    const messages = await f.logs("image");
    const thread = messages.find((row) => row.method === "thread/start");
    expect(thread.params).toMatchObject({
      sandbox: "read-only",
      approvalPolicy: "never",
    });
    expect(messages.filter((row) => row.method === "turn/start")).toHaveLength(
      1,
    );
    const jobs = await readdir(
      join(f.root, "yomni.model-cli", "connection-jobs"),
    );
    expect(
      JSON.parse(
        await readFile(
          join(f.root, "yomni.model-cli", "connection-jobs", jobs[0]!),
          "utf8",
        ),
      ),
    ).toMatchObject({ phase: "completed" });
  });
  it("requires both generation and process authority for isolated image tasks", async () => {
    const f = await fixture(),
      connection = await f.save("image"),
      client = new ModelConnectionTasksClient(f.consumer.services!.imageTasks!);
    const context = {
      projectId: "project",
      sessionId: randomUUID(),
      runId: randomUUID(),
      workspacePath: f.root,
      signal: new AbortController().signal,
    };
    for (const policy of [
      { readOnly: true },
      { permissionBudget: ["yomni.models.generate"] },
      { permissionBudget: ["yomni.process.spawn"] },
    ])
      await expect(
        f.consumer.withCallPolicy!(policy, () =>
          client.run(
            {
              connectionId: connection.id,
              capability: "yomni.connection.image-generation",
              content: "Create",
            },
            context,
          ),
        ),
      ).rejects.toMatchObject({ code: "PERMISSION" });
    await expect(readFile(join(f.root, "image.jsonl"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("rejects undecodable image task references before creating a subprocess", async () => {
    const f = await fixture();
    const connection = await f.save("image");
    f.decoder.mockResolvedValueOnce({ empty: true, width: 0, height: 0 });
    const client = new ModelConnectionTasksClient(
      f.consumer.services!.imageTasks!,
    );
    await expect(
      client.run(
        {
          connectionId: connection.id,
          capability: "yomni.connection.image-generation",
          content: "Create",
          references: [
            {
              bytes: Uint8Array.from(
                Buffer.from(
                  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
                  "base64",
                ),
              ),
            },
          ],
        },
        {
          projectId: "project",
          sessionId: randomUUID(),
          runId: randomUUID(),
          workspacePath: f.root,
          signal: new AbortController().signal,
        },
      ),
    ).rejects.toThrow("IMAGE_REFERENCE_INVALID");
    await expect(readFile(join(f.root, "image.jsonl"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
  it("holds browser sign-in beyond the start RPC and cancels it with its caller activation", async () => {
    const f = await fixture();
    const connection = await f.save("login");
    await f.client.login(connection.id);
    expect(f.openExternal).toHaveBeenCalledWith(
      { url: "https://auth.openai.com/fixture" },
      expect.anything(),
    );
    // Discovery can spawn the same executable alongside the login process.
    const loginPids = async () => (await f.logs("login"))
      .filter((row) => row.method === "account/login/start")
      .map((row) => row.pid);
    const [firstPid] = await loginPids();
    expect(() => process.kill(firstPid, 0)).not.toThrow();
    await f.client.cancelLogin(connection.id);
    expect(() => process.kill(firstPid, 0)).toThrow();
    expect((await f.logs("login"))
      .filter((row) => row.method === "account/login/cancel")
      .map((row) => row.pid)).toEqual([firstPid]);
    await f.client.login(connection.id);
    const [, secondPid] = await loginPids();
    expect(() => process.kill(secondPid, 0)).not.toThrow();
    f.enabled.delete("example.cli-consumer");
    await f.runtime.reconcile(f.enabled);
    await vi.waitFor(() => expect(() => process.kill(secondPid, 0)).toThrow());
  });
  it("starts an isolated Codex login without sharing the CLI-owned credential file", async () => {
    const f = await fixture();
    const connection = await f.save("login");
    const nativeHome = join(f.root, "native-codex");
    const nativeAuth = join(nativeHome, "auth.json");
    const isolatedHome = join(
      f.root,
      "yomni.model-cli",
      "cli-homes",
      connection.id,
    );
    await mkdir(nativeHome);
    await writeFile(nativeAuth, "{}");
    vi.stubEnv("CODEX_HOME", nativeHome);
    try {
      await f.client.login(connection.id);
      expect(f.openExternal).toHaveBeenCalledOnce();
      expect(await readdir(isolatedHome)).toEqual([]);
      expect((await stat(nativeAuth)).nlink).toBe(1);
      expect(await readFile(nativeAuth, "utf8")).toBe("{}");
      await f.client.cancelLogin(connection.id);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("can edit after stopping during the first checkpoint, before Codex receives the prompt", async () => {
    const f = await fixture();
    const connection = await f.save("complete");
    const controller = new AbortController();
    const call = await f.open(connection.id, controller.signal, undefined, "unsent");
    const write = bindingFiles.writeJson;
    const checkpoint = vi.spyOn(bindingFiles, "writeJson").mockImplementation(async (path, value) => {
      await write(path, value);
      if ((value as { pending?: boolean })?.pending) controller.abort();
    });
    try {
      await expect(drain(call.stream)).rejects.toThrow();
      expect(controller.signal.aborted).toBe(true);
    } finally {
      checkpoint.mockRestore();
    }
    await f.runtime.close();
    expect((await f.logs()).filter((row) => row.method === "turn/start")).toHaveLength(0);
    const reopened = await fixture(f.root);
    const next = await reopened.open(
      connection.id, undefined, call.request.sessionId, "replacement", [], [call.request.messages[0]!.id],
    );
    expect((await drain(next.stream)).at(-1)).toMatchObject({ type: "completed" });
    const turns = (await reopened.logs()).filter((row) => row.method === "turn/start");
    expect(turns).toHaveLength(1);
    expect(turns[0].params.input[0].text).toBe("replacement");
  });
  it("stops through the public runtime and replaces the interrupted input after reopening the plugins", async () => {
    const first = await fixture();
    const connection = await first.save("edit");
    const controller = new AbortController();
    const call = await first.open(connection.id, controller.signal, undefined, "obsolete");
    const reading = async () => {
      for await (const event of call.stream) {
        if (event.type === "text-delta") controller.abort();
      }
    };
    await expect(reading()).rejects.toThrow();
    expect(controller.signal.aborted).toBe(true);
    await first.runtime.close();
    const reopened = await fixture(first.root);
    const next = await reopened.open(
      connection.id, undefined, call.request.sessionId, "replacement", [], [call.request.messages[0]!.id],
    );
    expect((await drain(next.stream)).at(-1)).toMatchObject({ type: "completed" });
    const calls = await reopened.logs("edit");
    expect(calls.filter((row) => row.method === "turn/interrupt")).toHaveLength(1);
    expect(calls.filter((row) => row.method === "thread/turns/list")).toHaveLength(1);
    expect(calls.filter((row) => row.method === "thread/start")).toHaveLength(2);
    expect(calls.filter((row) => row.method === "turn/start")
      .map((row) => row.params.input[0].text)).toEqual(["obsolete", "replacement"]);
  }, 15_000);
  it("resumes only its own confirmed thread after closing and reopening the actual owners", async () => {
    const first = await fixture();
    const connection = await first.save();
    const call = await first.open(connection.id);
    await drain(call.stream);
    await first.runtime.close();
    const reopened = await fixture(first.root);
    expect((await reopened.client.list())[0]?.id).toBe(connection.id);
    const next = await reopened.open(
      connection.id,
      new AbortController().signal,
      call.request.sessionId,
      "Next",
      call.request.messages,
    );
    expect(await drain(next.stream)).toContainEqual({
      type: "text-delta",
      text: "native answer",
    });
    const messages = await reopened.logs();
    expect(
      messages.filter((row) => row.method === "thread/start"),
    ).toHaveLength(1);
    expect(
      messages.filter((row) => row.method === "thread/resume"),
    ).toHaveLength(1);
    expect(
      messages.find((row) => row.method === "thread/resume").params.threadId,
    ).toBe("fixture-thread");
  });
  it("owns adapters, isolated account homes and published model metadata and executes a real stdio process", async () => {
    const f = await fixture();
    const connection = await f.save();
    const info = await f.client.inspect(connection.id);
    expect(info.account).toMatchObject({
      managed: true,
      label: "fixture@example.test",
    });
    expect((await f.models.list())[0]?.connection).toMatchObject({
      kind: "agent",
      instanceId: connection.id,
    });
    const call = await f.open(connection.id);
    const events = await drain(call.stream);
    expect(events).toEqual(
      expect.arrayContaining([
        { type: "text-delta", text: "native answer" },
        { type: "thinking-delta", text: "native thought" },
        expect.objectContaining({ type: "external-tool", status: "completed" }),
        expect.objectContaining({
          type: "completed",
          usage: {
            inputTokens: 5,
            outputTokens: 3,
            cacheReadTokens: 2,
            reasoningTokens: 1,
          },
        }),
      ]),
    );
    expect(
      (await f.logs())
        .filter((row) => row.kind === "spawn")
        .every((row) => row.isolated),
    ).toBe(true);
    expect(JSON.stringify(await f.client.list())).not.toContain("accessToken");
  });
  async function runWithHostTool(
    f: Awaited<ReturnType<typeof fixture>>,
    { selection, request }: { selection: StartRunInput["selection"]; request: ModelRequest },
    execute: () => Promise<string>,
    tool = "web_search",
  ) {
    const selected = await f.models.resolveSelection(selection);
    expect(selected.provider.agentRuntime).toMatchObject(AGENT_RUNTIME_CONTRACT);
    const scope = {
      signal: request.signal,
      sessionId: request.sessionId,
      projectId: request.projectId!,
    };
    const handle = await f.consumer.selectService!("agentRuntime", {
      provider: selected.provider.owner,
      service: selected.provider.agentRuntime!.id,
    }, scope);
    return drain(handle.stream("run", {
      request,
      dependencies: {
        nativeConnection: { selection },
        nativeProcessAllowed: true,
        externalToolsAllowed: true,
        model: { stream() { throw new Error("Native CLI owns inference"); } },
        executor: {
          definitions: () => [{
            id: tool, title: tool, description: "Tool", inputSchema: { type: "object" }, requiredPermissions: [],
          }],
          execute,
          title: (name) => name,
          completedCall: () => undefined,
        },
      },
    } satisfies AgentRunInvocation, scope));
  }
  it.each(["valid", "cancel", "unavailable"])("persists one native ACP form and only returns actual user answers (%s)", async scenario => {
    const f = await fixture();
    const executable = join(f.root, "form.cjs");
    await writeFile(executable, `
      const send = data => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
      let prompt, forms, form;
      require("node:readline").createInterface({input:process.stdin}).on("line", line => {
        const { id, method, params, result, error } = JSON.parse(line);
        if (method === "initialize") {
          forms = !!params.clientCapabilities.elicitation?.form;
          send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
        } else if (method === "session/new") {
          send({ id, result: { sessionId:"test", models:{currentModelId:"fixture",
            availableModels:[{modelId:"fixture", name:"Fixture"}]} } });
        } else if (method === "session/prompt") {
          prompt = id;
          form = { id:"request", method:"elicitation/create", params:{
            mode:"form", sessionId:"test", message:"Deploy", requestedSchema:{
              properties:{region:{type:"string",enum:["eu","us"]}}, required:["region"]
            }
          } };
          send(form);
        } else if (id === "request") {
          // Retransmit only after the first reply. A duplicate in flight is
          // ignored by ACP, regardless of how stdout chunks the two frames.
          if (!global.first) { global.first = result || error; send(form); return; }
          if (JSON.stringify(global.first) !== JSON.stringify(result || error)) process.exit(2);
          send({ method:"session/update", params:{sessionId:"test", update:{
            sessionUpdate:"agent_message_chunk", content:{type:"text",text:JSON.stringify({forms,result,denied:!!error})}
          }} });
          send({ id:prompt, result:{ stopReason:"end_turn" } });
        } else send({id,result:{}});
      });
    `);
    const connection = await f.client.save({
      name: "Form CLI", adapterId: "opencode", executable, authentication: "cli", enabled: true, models: ["fixture"],
    });
    const selection = { profileId: connection.id, model: "fixture", reasoningEffort: "none" as const };
    const request: ModelRequest = {
      sessionId: randomUUID() as SessionId, runId: randomUUID() as RunId, projectId: "project",
      signal: AbortSignal.timeout(8000), workspacePath: f.root, tools: [],
      messages: [{ role: "user", id: randomUUID(), createdAt: "", content: "configure" }],
    };
    const execute = vi.fn(async () => JSON.stringify({
      answered: scenario === "valid", cancelled: scenario !== "valid",
      responses: [{ questionId: "q1", selectedIds: ["o2"], otherText: "", skipped: false }],
    }));
    const events = await runWithHostTool(f, { request, selection }, execute,
      scenario === "unavailable" ? "web_search" : "ask_user_question");
    expect(execute).toHaveBeenCalledTimes(scenario === "unavailable" ? 0 : 1);
    if (scenario !== "unavailable") {
      expect(events).toContainEqual(expect.objectContaining({
        type: "tool-started", call: expect.objectContaining({ name: "ask_user_question", input: {
          questions: [expect.objectContaining({ id: "q1", skippable: false, allowOther: false,
            options: [{id:"o1", title:"eu"}, {id:"o2", title:"us"}] })],
        } }),
      }));
      expect(events.filter(event => (event as {type:string}).type === "tool-finished")).toHaveLength(1);
    }
    const text = JSON.stringify(scenario === "unavailable" ? { forms:false, denied:true } :
      { forms:true, result:scenario === "valid" ? { action:"accept", content:{region:"us"} } : {action:"cancel"}, denied:false });
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", text }));
    expect(events.at(-1)).toMatchObject({ type: "completed" });
  });
  it("opens the same host tools for a standalone native profile", async () => {
    const f = await fixture();
    const connection = await f.save("mcp");
    const execute = vi.fn(async () => "fixture search result");
    const events = await runWithHostTool(f, await f.open(connection.id), execute);
    expect(events).toContainEqual(expect.objectContaining({
      type: "tool-finished",
      message: expect.objectContaining({ content: "fixture search result" }),
    }));
    expect(events).not.toContainEqual(expect.objectContaining({
      type: "external-tool", name: "yomni/web_search",
    }));
    expect(events.at(-1)).toMatchObject({ type: "completed" });
    expect(execute).toHaveBeenCalledOnce();
  });
  it("rejects a second delivery during a tool write and a stale retry after reopening", async () => {
    const f = await fixture();
    const connection = await f.save("mcp-save");
    const original = await f.open(connection.id, undefined, undefined, "original task");
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const execute = vi.fn(async () => {
      await gate;
      return "fixture search result";
    });
    const first = runWithHostTool(f, original, execute);
    try {
      await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce(), { timeout: 5000 });
      await expect(runWithHostTool(f, original, execute)).rejects.toThrow(/TERMINAL_BUSY|active Codex turn/);
    } finally {
      release();
      expect((await first).at(-1)).toMatchObject({ type: "completed" });
    }
    await f.runtime.close();
    const reopened = await fixture(f.root);
    const stale = { ...original, request: { ...original.request, runId: randomUUID() as RunId } };
    await expect(runWithHostTool(reopened, stale, execute)).rejects.toThrow(/already been delivered/);
    const next = await reopened.open(connection.id, undefined, original.request.sessionId,
      "next input", original.request.messages);
    expect((await runWithHostTool(reopened, next, execute)).at(-1)).toMatchObject({ type: "completed" });
    expect(execute).toHaveBeenCalledOnce();
    const calls = await reopened.logs("mcp-save");
    expect(calls.filter(row => row.method === "turn/start").map(row => row.params.input[0].text))
      .toEqual(["original task", "next input"]);
  }, 20_000);
  it.each(["before", "after"])(
    "does not replay a host write when the final checkpoint fails %s commit and the user edits on restart",
    async phase => {
      const f = await fixture();
      const connection = await f.save("mcp-save");
      const original = await f.open(connection.id, undefined, undefined, "original task");
      const ledger = join(f.root, "effects.txt");
      const execute = vi.fn(async () => {
        await writeFile(ledger, "effect\n", { flag: "a" });
        return "fixture search result";
      });
      const write = bindingFiles.writeJson;
      let binding = "";
      const checkpoint = vi.spyOn(bindingFiles, "writeJson").mockImplementation(async (path, value) => {
        const record = value as { pending?: boolean; lastTurnId?: string };
        if (record?.lastTurnId !== "fixture-turn" || record.pending) return write(path, value);
        binding = path;
        if (phase === "after") await write(path, value);
        throw new Error("fixture final checkpoint failure");
      });
      try {
        await expect(runWithHostTool(f, original, execute)).rejects.toThrow(/checkpoint failure/);
      } finally {
        checkpoint.mockRestore();
      }
      expect(execute).toHaveBeenCalledOnce();
      expect(await readFile(ledger, "utf8")).toBe("effect\n");
      const saved = JSON.parse(await readFile(binding, "utf8"));
      expect(saved.lastMessageId).toBe(original.request.messages[0]!.id);
      if (phase === "before") expect(saved).toMatchObject({ pending: true, pendingTurnId: "fixture-turn" });
      else expect(saved.lastTurnId).toBe("fixture-turn");
      await f.runtime.close();
      const reopened = await fixture(f.root);
      const edit = await reopened.open(connection.id, undefined, original.request.sessionId,
        "replacement", [], [saved.lastMessageId]);
      const result = runWithHostTool(reopened, edit, execute);
      if (phase === "before") {
        await expect(result).rejects.toThrow(/edited history/);
        expect(JSON.parse(await readFile(binding, "utf8"))).toEqual(saved);
      } else {
        expect((await result).at(-1)).toMatchObject({ type: "completed" });
        expect(JSON.parse(await readFile(binding, "utf8")).lastMessageId).toBe(edit.request.messages[0]!.id);
      }
      const calls = await reopened.logs("mcp-save");
      expect(calls.filter(row => row.method === "thread/revert")).toHaveLength(phase === "before" ? 0 : 1);
      expect(calls.filter(row => row.method === "turn/start").map(row => row.params.input[0].text))
        .toEqual(phase === "before" ? ["original task"] : ["original task", "replacement"]);
      expect(execute).toHaveBeenCalledOnce();
      expect(await readFile(ledger, "utf8")).toBe("effect\n");
    }, 20_000,
  );
  it("applies the selected model's input budget on the native runtime service without a tool executor", async () => {
    const f = await fixture();
    const connection = await f.save();
    const createdAt = new Date().toISOString();
    const { selection, request } = await f.open(
      connection.id,
      undefined,
      undefined,
      "Continue with the saved decisions.",
      [
        {
          id: "original-task",
          role: "user",
          content: "Track the decisions.",
          createdAt,
        },
        {
          id: "old-tool-dump",
          role: "tool",
          content: " event field".repeat(6_000),
          createdAt,
        },
      ],
    );
    const { provider } = await f.models.resolveSelection(selection);
    const scope = {
      signal: request.signal,
      sessionId: request.sessionId,
      projectId: request.projectId!,
    };
    const handle = await f.consumer.selectService!(
      "agentRuntime",
      { provider: provider.owner, service: provider.agentRuntime!.id },
      scope,
    );
    const invocation = {
      request,
      dependencies: {
        nativeConnection: { selection },
        nativeProcessAllowed: true,
        externalToolsAllowed: true,
        model: {
          stream() { throw new Error("Native CLI owns inference"); },
        },
        context: { inputBudget: 16_000 },
      },
    } satisfies AgentRunInvocation;
    const events = await drain(handle.stream("run", invocation, scope));
    const turn = (await f.logs()).find((row) => row.method === "turn/start");
    const text = turn?.params.input[0].text;
    expect(text).toContain("Track the decisions.");
    expect(text).not.toContain("old-tool-dump");
    expect(text).toMatch(/Continue with the saved decisions\.$/);
    expect(events.at(-1)).toMatchObject({ type: "completed" });
  });
  it("cancels a live subprocess when its connection is disabled and rejects the old stream after re-enable", async () => {
    const f = await fixture();
    const connection = await f.save("stall");
    const call = await f.open(connection.id);
    const reading = drain(call.stream);
    await vi.waitFor(async () =>
      expect(
        (await f.logs("stall")).some((row) => row.method === "turn/start"),
      ).toBe(true),
    );
    const resources = f.consumer.services!.resources!;
    const livePid = (await f.logs("stall")).filter((row) => row.kind === "spawn").at(-1).pid;
    await expect(resources.call("list", {})).resolves.toEqual([
      expect.objectContaining({
        kind: "agent",
        pids: [livePid],
        projectId: "project",
        sessionId: call.request.sessionId,
        workspacePath: f.root,
      }),
    ]);
    await f.client.save({ ...connection, enabled: false });
    await expect(reading).rejects.toThrow();
    await expect(resources.call("list", {})).resolves.toEqual([]);
    expect((await f.models.list())[0]?.enabled).toBe(false);
    await f.client.save({ ...connection, enabled: true });
    await expect(
      call.stream[Symbol.asyncIterator]().next(),
    ).resolves.toMatchObject({ done: true });
  });
  it.each(["caller", "provider"])(
    "revokes an active native process with its %s activation",
    async (target) => {
      const f = await fixture();
      const connection = await f.save("stall");
      const reading = drain((await f.open(connection.id)).stream);
      const rejected = expect(reading).rejects.toThrow();
      await vi.waitFor(async () =>
        expect(
          (await f.logs("stall")).some((row) => row.method === "turn/start"),
        ).toBe(true),
      );
      f.enabled.delete(
        target === "caller" ? "example.cli-consumer" : "yomni.model-cli",
      );
      await f.runtime.reconcile(f.enabled);
      await rejected;
      const pid = (await f.logs("stall"))
        .filter((row) => row.kind === "spawn")
        .at(-1).pid;
      expect(() => process.kill(pid, 0)).toThrow();
    },
  );
  it("uses the ordinary approval service for external actions and cancellation revokes a pending decision", async () => {
    const f = await fixture();
    const connection = await f.save("approve");
    const controller = new AbortController();
    const reading = drain(
      (await f.open(connection.id, controller.signal)).stream,
    );
    const rejected = expect(reading).rejects.toThrow();
    await vi.waitFor(() => expect(f.pending()).toBeDefined());
    expect(f.pending()!.input).toMatchObject({
      call: { name: "cli.action", input: { command: "fixture command" } },
      context: { projectId: "project" },
    });
    controller.abort();
    await rejected;
    expect(f.pending()!.signal.aborted).toBe(true);
    f.pending()!.allow(true);
    expect(
      (await f.logs("approve")).filter((row) => row.id === 700 && row.result),
    ).toHaveLength(0);
  });
  it("uses a discovered generic byte decoder for completed native images", async () => {
    const f = await fixture();
    const connection = await f.save("image");
    const events = await drain((await f.open(connection.id)).stream);
    expect((await f.logs("image")).find(row => row.method === "turn/start")?.params).toMatchObject({ serviceTier: "priority", effort: "high" });
    expect(f.decoder).toHaveBeenCalledOnce();
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "external-tool",
          name: "imageGeneration",
          status: "completed",
          images: [expect.objectContaining({ mimeType: "image/png" })],
        }),
      ]),
    );
  });
  it("keeps text inference available without a platform decoder and reports image import as unavailable without retrying", async () => {
    const f = await fixture();
    f.enabled.delete("example.image-codec");
    await f.runtime.reconcile(f.enabled);
    const text = await f.save();
    expect(await drain((await f.open(text.id)).stream)).toContainEqual({
      type: "text-delta",
      text: "native answer",
    });
    const image = await f.save("image");
    const events = await drain((await f.open(image.id)).stream);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "external-tool",
          name: "imageGeneration",
          status: "failed",
          output: expect.stringContaining("Enable an image decoder provider"),
        }),
      ]),
    );
    expect(
      (await f.logs("image")).filter((row) => row.method === "turn/start"),
    ).toHaveLength(1);
    expect(f.decoder).not.toHaveBeenCalled();
  });
});
