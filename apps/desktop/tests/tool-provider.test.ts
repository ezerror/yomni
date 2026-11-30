import { afterEach, describe, expect, it, vi } from "vitest";
import { PluginRuntime, ResourceLifetime } from "@yomni/plugin-host";
import type {
  PluginContext,
  ServiceCallContext,
  ServiceCallerAuthority,
  ToolContribution,
  ToolContext,
} from "@yomni/contracts";
import { TOOL_PROVIDER_CONTRACT } from "@yomni/contracts";
import {
  createToolProvider,
  toolProviderContributions,
  toolProviderRevision,
  toolAuthorizationFingerprint,
} from "../../../packages/plugin-sdk/src/tool-provider";
import {
  TOOL_AUTHORIZATIONS_CONTRACT,
  TOOL_AUTHORIZATION_PERMISSION,
} from "@yomni/contracts/tool-provider";
import { randomUUID } from "node:crypto";
import { inferToolProviderMetadata } from "../../../packages/plugin-build/src/tool-provider-metadata.mjs";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { agentToolsRuntime } from "../../../tools/test-fixtures/agent-tools-runtime";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const definition = (id = "read", permissions = ["yomni.fs.read"]) => ({
  id,
  title: id,
  description: id,
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
  requiredPermissions: permissions,
});
const value = {
  projectId: "project",
  sessionId: "session",
  runId: "run",
  toolCallId: "call",
};
function fixture(
  tool: ToolContribution,
  grants = ["yomni.fs.read", "yomni.fs.write"],
) {
  const owner = new AbortController();
  const caller = new AbortController();
  const request = new AbortController();
  const lifetime = new ResourceLifetime(owner.signal);
  const tokens = new Map<
    string,
    { fingerprint: string; budget: readonly string[]; readOnly: boolean }
  >();
  const preparedInputs = new Map<string, unknown>();
  const host: PluginContext = {
    pluginId: "example.provider",
    storagePath: "unused",
    lifetime,
    signal: lifetime.signal,
    grantedPermissions: new Set(["yomni.fs.read", "yomni.fs.write"]),
    withCallPolicy: (_policy, operation) => operation(),
    selectService: async () => ({
      apiVersion: 1,
      call: async (_method, input) => {
        const claim =
          input as import("@yomni/contracts/tool-provider").ToolAuthorizationClaim;
        const token = tokens.get(claim.authorization);
        if (!token || token.fingerprint !== toolAuthorizationFingerprint(claim))
          throw new Error("Authorization mismatch");
        tokens.delete(claim.authorization);
        return {
          signal: AbortSignal.any([owner.signal, caller.signal]),
          permissionBudget: token.budget,
          readOnly: token.readOnly,
        };
      },
      stream: () => {
        throw new Error("unused");
      },
      subscribe: () => {
        throw new Error("unused");
      },
    }),
  };
  const service = createToolProvider(host, [tool]);
  cleanups.push(() => lifetime.dispose());
  const authority: ServiceCallerAuthority = {
    pluginId: "example.caller",
    manifest: {
      apiVersion: 1,
      id: "example.caller",
      name: "Caller",
      main: "test.js",
      version: "1",
      declarations: {},
      permissions: [...grants, TOOL_AUTHORIZATION_PERMISSION],
      provides: {
        "example.caller.authorizations": TOOL_AUTHORIZATIONS_CONTRACT,
      },
    },
    grantedPermissions: [...grants, TOOL_AUTHORIZATION_PERMISSION],
    permissionBudget: grants,
    signal: caller.signal,
    available: () => !caller.signal.aborted,
  };
  const context: ServiceCallContext = {
    caller: authority.pluginId,
    callerAuthority: authority,
    ownerSignal: caller.signal,
    signal: request.signal,
    depth: 1,
    projectId: value.projectId,
    sessionId: value.sessionId,
  };
  const inputLifetime = new AbortController();
  const payload = (name: string, raw: unknown, scope = context) => {
    if (name === "catalog" || name === "releasePrepared") return raw;
    const input: Record<string, unknown> = {
      revision: toolProviderRevision([tool.definition]),
      ...(raw as Record<string, unknown>),
    };
    const operationInput =
      name === "preview"
        ? { delta: input.delta, reset: input.reset === true }
        : name === "execute"
          ? preparedInputs.get(input.preparedId as string)
          : input.input;
    const authorization = randomUUID();
    const claim = {
      ...input,
      phase: name,
      ...(operationInput === undefined ? {} : { input: operationInput }),
    } as unknown as import("@yomni/contracts/tool-provider").ToolAuthorizationClaim;
    tokens.set(authorization, {
      fingerprint: toolAuthorizationFingerprint(claim),
      budget: scope.callerAuthority?.permissionBudget ?? grants,
      readOnly: scope.callerAuthority?.readOnly === true,
    });
    return { ...input, authorization };
  };
  const call = async (name: string, input: unknown, scope = context) => {
    const result = await service.methods[name]!.call(
      payload(name, input, scope),
      scope,
    );
    if (name === "prepare")
      preparedInputs.set(
        (result as { id: string }).id,
        (result as { input: unknown }).input,
      );
    return result;
  };
  const prepare = (input = { path: "file" }) =>
    call("prepare", {
      tool: tool.definition.id,
      input,
      context: value,
      lifetime: inputLifetime.signal,
    });
  return {
    owner,
    caller,
    request,
    lifetime,
    service,
    authority,
    context,
    inputLifetime,
    call,
    payload,
    prepare,
  };
}
describe("standard tool provider adapter", () => {
  it("retains explicit unlimited and long provider execution deadlines without an SDK ceiling", async () => {
    for (const executionTimeoutMs of [0, 2 ** 32]) {
      const f = fixture({
        definition: definition(),
        prepare: async (input) => ({
          input,
          preview: undefined,
          executionTimeoutMs,
        }),
        execute: async () => "read",
      });
      await expect(f.prepare()).resolves.toMatchObject({ executionTimeoutMs });
    }
  });
  it("rejects stale revisions and kernel-derived permission or read-only attenuation before callbacks run", async () => {
    const execute = vi.fn(async () => "write");
    const f = fixture({
      definition: definition("write", ["yomni.fs.write"]),
      execute,
    });
    const input = {
      tool: "write",
      input: { path: "file" },
      context: value,
      lifetime: f.inputLifetime.signal,
    };
    await expect(
      f.call("prepare", { ...input, revision: "obsolete" }),
    ).rejects.toThrow("catalog changed");
    await expect(
      f.call("prepare", input, {
        ...f.context,
        callerAuthority: { ...f.authority, permissionBudget: ["yomni.fs.read"] },
      }),
    ).rejects.toThrow("permission");
    await expect(
      f.call("prepare", input, {
        ...f.context,
        callerAuthority: { ...f.authority, readOnly: true },
      }),
    ).rejects.toThrow("permission");
    expect(execute).not.toHaveBeenCalled();
  });
  it("publishes mixed tool metadata without granting a direct caller execution authority", async () => {
    const providerTools = [
      { definition: definition(), execute: vi.fn(async () => "read") },
      {
        definition: definition("write", ["yomni.fs.write"]),
        execute: vi.fn(async () => "write"),
      },
    ];
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "unused",
    );
    cleanups.push(() => runtime.close());
    runtime.add({
      manifest: {
        apiVersion: 1,
        id: "example.provider",
        name: "Provider",
        main: "test.js",
        version: "1",
        tools: providerTools.map((tool) => tool.definition),
        declarations: {},
        permissions: ["yomni.fs.read", "yomni.fs.write"],
        provides: { "example.provider.tools": TOOL_PROVIDER_CONTRACT },
      },
      load: async () => ({
        activate: async (host) =>
          toolProviderContributions(host, { tools: providerTools }),
      }),
    });
    let handle!: import("@yomni/contracts").ServiceHandle;
    runtime.add({
      manifest: {
        apiVersion: 1,
        id: "example.caller",
        name: "Caller",
        main: "test.js",
        version: "1",
        declarations: {},
        permissions: ["yomni.fs.read"],
        consumes: { tools: { ...TOOL_PROVIDER_CONTRACT, autoBind: true } },
      },
      load: async () => ({
        activate: async (host) => {
          handle = host.services!.tools!;
        },
      }),
    });
    await runtime.reconcile(new Set(["example.provider", "example.caller"]));
    expect(runtime.list().map((entry) => entry.state)).toEqual([
      "active",
      "active",
    ]);
    const catalog = (await handle.call("catalog", {})) as {
      revision: string;
      definitions: unknown[];
    };
    expect(catalog.definitions).toEqual(
      providerTools.map((tool) => tool.definition),
    );
    const scope = { projectId: value.projectId, sessionId: value.sessionId };
    await expect(
      handle.call(
        "prepare",
        {
          tool: "write",
          revision: catalog.revision,
          context: value,
          input: { path: "file" },
          lifetime: new AbortController().signal,
        },
        scope,
      ),
    ).rejects.toThrow(/authoriz/);
    await expect(
      handle.call(
        "prepare",
        {
          tool: "read",
          revision: catalog.revision,
          context: value,
          input: { path: "file" },
          lifetime: new AbortController().signal,
        },
        scope,
      ),
    ).rejects.toThrow(/authoriz/);
    expect(providerTools[0]!.execute).not.toHaveBeenCalled();
    expect(providerTools[1]!.execute).not.toHaveBeenCalled();
  });
  it("records admitted tool-run provenance only for session background tasks", async () => {
    const tool = definition("start_fixture_task", ["yomni.fs.write"]);
    const source = "example.background-provider";
    const f = await agentToolsRuntime({
      consumerPermissions: ["yomni.fs.write"],
      sources: [{
        manifest: {
          apiVersion: 1, id: source, name: "Background fixture", main: "test.js",
          version: "1", declarations: {}, permissions: tool.requiredPermissions,
          tools: [tool], provides: { [source + ".tools"]: TOOL_PROVIDER_CONTRACT },
          consumes: { toolAuthorizations: {
            ...TOOL_AUTHORIZATIONS_CONTRACT, optional: true, autoBind: true, bindingMode: "dynamic",
          } },
        },
        load: async () => ({
          activate: async (host) => toolProviderContributions(host, {
            tools: [{
              definition: tool,
              execute: async (_, context) => {
                for (const scope of ["session", "project"] as const) {
                  host.tasks!.start({ context, title: scope, scope, run: async () => {} });
                }
                return "started";
              },
            }],
          }),
        }),
      }],
    });
    cleanups.push(() => f.close());
    const context = { ...value, signal: new AbortController().signal };
    const executor = await f.client.openExecutor(context);
    try {
      expect(await executor.execute({
        id: "call", name: tool.id, input: { path: "not written" },
      }, context)).toContain("started");
      expect(f.runtime.tasks.list().map(({ title, binding }) => [title, binding.runId]))
        .toEqual([["session", value.runId], ["project", undefined]]);
    } finally {
      await executor.close();
    }
  });
  it("keeps a versioned preparation unavailable to an older tool manager", async () => {
    const version = "1".repeat(64);
    const execute = vi.fn(async () => "version approved");
    const f = fixture({
      definition: definition(),
      prepare: async (input) => ({ input, approvalVersion: version, preview: {} }),
      execute,
    });
    const prepared = await f.prepare() as { id: string };
    const request = { tool: "read", context: value, preparedId: prepared.id };
    await expect(f.call("execute", request)).rejects.toThrow("version-aware approval");
    await expect(f.call("execute", { ...request, approvalVersion: "2".repeat(64) }))
      .rejects.toThrow("version-aware approval");
    expect(execute).not.toHaveBeenCalled();
    await expect(f.call("execute", { ...request, approvalVersion: version }))
      .resolves.toBe("version approved");
    expect(execute).toHaveBeenCalledOnce();
  });
  it("retains opaque preparations after the short RPC ends, executes private prepared input once, and releases exactly once", async () => {
    const dispose = vi.fn();
    const execute = vi.fn(async (input: unknown) => input);
    const f = fixture({
      definition: definition(),
      prepare: async () => ({
        input: { path: "canonical" },
        preview: { path: "canonical" },
        dispose,
      }),
      execute,
    });
    const prepared = (await f.prepare()) as { id: string; input: unknown };
    expect(prepared).toMatchObject({ input: { path: "canonical" } });
    expect("dispose" in prepared).toBe(false);
    f.request.abort();
    expect(dispose).not.toHaveBeenCalled();
    const context = { ...f.context, signal: new AbortController().signal };
    await expect(
      f.call(
        "execute",
        {
          tool: "read",
          preparedId: prepared.id,
          context: value,
          input: { path: "injected" },
        },
        context,
      ),
    ).rejects.toThrow("Unknown");
    expect(
      await f.call(
        "execute",
        { tool: "read", preparedId: prepared.id, context: value },
        context,
      ),
    ).toEqual({ path: "canonical" });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    await expect(
      f.call(
        "execute",
        { tool: "read", preparedId: prepared.id, context: value },
        context,
      ),
    ).rejects.toThrow("unavailable");
    await f.call("releasePrepared", { id: prepared.id }, context);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
  it("fences preparations by the real caller signal and exact call context, refusing a same-name new generation", async () => {
    const dispose = vi.fn();
    const f = fixture({
      definition: definition(),
      prepare: async (input) => ({ input, preview: input, dispose }),
      execute: async () => "ok",
    });
    const prepared = (await f.prepare()) as { id: string };
    const replacement = {
      ...f.context,
      callerAuthority: { ...f.authority, signal: new AbortController().signal },
    };
    await expect(
      f.call(
        "execute",
        {
          tool: "read",
          context: value,
          preparedId: prepared.id,
          revision: ((await f.call("catalog", {})) as { revision: string })
            .revision,
        },
        replacement,
      ),
    ).rejects.toThrow("unavailable");
    await expect(
      f.call("releasePrepared", { id: prepared.id }, replacement),
    ).rejects.toThrow("different caller activation");
    await expect(
      f.call("execute", {
        tool: "read",
        context: { ...value, runId: "other" },
        preparedId: prepared.id,
      }),
    ).rejects.toThrow("unavailable");
    f.caller.abort();
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });
  it("disposes late prepare results after cancellation and waits for real settlement before provider disposal", async () => {
    let resolve!: (value: {
      input: unknown;
      preview: unknown;
      dispose(): void;
    }) => void;
    const dispose = vi.fn();
    const f = fixture({
      definition: definition(),
      prepare: () =>
        new Promise((done) => {
          resolve = done;
        }),
      execute: async () => "unused",
    });
    const preparing = f.prepare().catch((error) => error);
    await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
    f.request.abort(new Error("cancelled"));
    let closed = false;
    const closing = f.lifetime.dispose().then(() => {
      closed = true;
    });
    await new Promise((done) => setTimeout(done, 10));
    expect(closed).toBe(false);
    resolve({ input: { path: "file" }, preview: {}, dispose });
    expect(await preparing).toBeInstanceOf(Error);
    await closing;
    expect(dispose).toHaveBeenCalledTimes(1);
  });
  it("does not dispose resources while execution still uses them, even after explicit release", async () => {
    let finish!: () => void;
    let signal!: AbortSignal;
    const dispose = vi.fn();
    const f = fixture({
      definition: definition(),
      prepare: async (input) => ({ input, preview: input, dispose }),
      execute: async (_input, context) => {
        signal = context.signal;
        await new Promise<void>((done) => {
          finish = done;
        });
        return "late";
      },
    });
    const prepared = (await f.prepare()) as { id: string };
    const executing = f
      .call("execute", {
        tool: "read",
        context: value,
        preparedId: prepared.id,
      })
      .catch((error) => error);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    await f.call("releasePrepared", { id: prepared.id });
    expect(signal.aborted).toBe(true);
    expect(dispose).not.toHaveBeenCalled();
    finish();
    expect(await executing).toBeInstanceOf(Error);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
  it("streams progress without exporting callbacks and validates JSON Schema dialects before preparation", async () => {
    let finish!: () => void;
    const f = fixture({
      definition: {
        ...definition(),
        inputSchema: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "array",
          prefixItems: [{ type: "string" }],
          items: false,
        },
      },
      execute: async (_input, context) => {
        await context.reportProgress?.("working");
        await new Promise<void>((done) => {
          finish = done;
        });
        return { ok: true };
      },
    });
    await expect(
      f.call("prepare", {
        tool: "read",
        input: [1],
        context: value,
        lifetime: f.inputLifetime.signal,
      }),
    ).rejects.toThrow("INVALID_ARGUMENTS");
    const prepared = (await f.call("prepare", {
      tool: "read",
      input: ["valid"],
      context: value,
      lifetime: f.inputLifetime.signal,
    })) as { id: string };
    const iterator = f.service.methods.execute!.stream!(
      f.payload("execute", {
        tool: "read",
        preparedId: prepared.id,
        context: value,
        revision: ((await f.call("catalog", {})) as { revision: string })
          .revision,
      }),
      f.context,
    )[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({
      done: false,
      value: { type: "progress", message: "working" },
    });
    finish();
    expect(await iterator.next()).toEqual({
      done: false,
      value: { type: "result", value: { ok: true } },
    });
    expect((await iterator.next()).done).toBe(true);
  });
  it("rejects host impersonation, self-reported grants, invalid scopes and callback-shaped context", async () => {
    const f = fixture({ definition: definition(), execute: async () => "ok" });
    await expect(
      f.call("catalog", {}, {
        ...f.context,
        callerAuthority: undefined,
      } as never),
    ).rejects.toThrow("calling plugin activation");
    await expect(
      f.call("validate", {
        tool: "read",
        context: value,
        grants: ["yomni.fs.write"],
      }),
    ).rejects.toThrow("Unknown");
    await expect(
      f.call("validate", {
        tool: "read",
        context: { ...value, projectId: "other" },
      }),
    ).rejects.toThrow("scope mismatch");
    await expect(
      f.call("validate", {
        tool: "read",
        context: { ...value, reportProgress: () => {} },
      }),
    ).rejects.toThrow("callbacks");
  });
  it("preserves canonical definition metadata, preview hooks and retained-result guards", async () => {
    const clear = vi.fn();
    const f = fixture({
      definition: { ...definition(), workspaceEffects: "input" },
      hasWorkspaceEffects: (input) =>
        (input as { path: string }).path !== "read",
      observeInputDelta: async (delta) => ({ text: delta }),
      clearInputPreview: clear,
      isResultAvailable: (input) => (input as { path: string }).path === "read",
      execute: async () => "ok",
    });
    expect(
      ((await f.call("catalog", {})) as { definitions: unknown[] }).definitions,
    ).toEqual([{ ...definition(), workspaceEffects: "input" }]);
    expect(
      await f.call("validate", {
        tool: "read",
        input: { path: "read" },
        context: value,
      }),
    ).toMatchObject({ available: true, workspaceEffects: false });
    expect(
      await f.call("preview", { tool: "read", delta: "hello", context: value }),
    ).toEqual({ text: "hello" });
    await f.call("preview", {
      tool: "read",
      delta: "",
      reset: true,
      context: value,
    });
    expect(clear).toHaveBeenCalledOnce();
    expect(
      await f.call("resultAvailable", {
        tool: "read",
        input: { path: "write" },
        context: value,
      }),
    ).toBe(false);
  });
});
describe("tool provider metadata inference", () => {
  it("publishes separate hook permission groups with complete portable operation metadata", () => {
    const inferred = inferToolProviderMetadata("example.policy", {
      contributions: ["toolHooks"],
      permissions: ["yomni.tools.intercept"],
      provides: {},
    });
    expect(inferred.provides).toEqual({
      "example.policy.tool-guards": {
        contract: "yomni.tools.guards",
        apiVersion: 1,
        transport: "reference",
      },
    });
    expect(
      inferred.declarations.provides.access.map((entry) => entry.target),
    ).toEqual([
      {
        kind: "service-method",
        contract: "yomni.tools.guards",
        operation: "catalog",
      },
      {
        kind: "service-method",
        contract: "yomni.tools.guards",
        operation: "invoke",
      },
    ]);
    expect(
      inferred.declarations.provides.access.every(
        (entry) => entry.locales?.zh?.description && entry.group?.title,
      ),
    ).toBe(true);
    expect(inferToolProviderMetadata("example.policy", inferred)).toEqual(
      inferred,
    );
  });
  it("produces complete idempotent portable service metadata while retaining tool definitions", () => {
    const original = { tools: [definition()], declarations: {}, provides: {} };
    const result = inferToolProviderMetadata("example.provider", original);
    expect(original.provides).toEqual({});
    expect(result.tools).toEqual(original.tools);
    expect(result.provides).toEqual({
      "example.provider.tools": TOOL_PROVIDER_CONTRACT,
    });
    expect(result.declarations.provides.access).toHaveLength(7);
    for (const entry of result.declarations.provides.access) {
      expect(entry.group?.locales?.zh?.title).toBeTruthy();
      expect(entry.locales?.zh?.description).toBeTruthy();
    }
    expect(inferToolProviderMetadata("example.provider", result)).toEqual(
      result,
    );
  });
  it("builds an explicit provider using the real compiler and persists complete inferred declarations", async () => {
    const parent = resolve("artifacts");
    await mkdir(parent, { recursive: true });
    const root = await mkdtemp(join(parent, "tool-provider-build-"));
    try {
      await mkdir(join(root, "src"));
      const declaration = {
        title: "Built tools",
        permissions: [],
        tools: [definition("echo", [])],
        provides: { "example.built-tools.tools": TOOL_PROVIDER_CONTRACT },
        declarations: {},
      };
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({
          name: "tool-provider-build-test",
          version: "1.0.0",
          type: "module",
          exports: "./dist/index.cjs",
          devDependencies: { "@yomni/plugin-sdk": "0.1.0" },
          yomni: {
            id: "example.built-tools",
            apiVersion: 1,
            runtime: "node",
            manifest: "./yomni-manifest.json",
          },
        }),
      );
      await writeFile(
        join(root, "yomni-manifest.json"),
        JSON.stringify(declaration),
      );
      await writeFile(
        join(root, "src/index.ts"),
        `import {toolProviderContributions} from '@yomni/plugin-sdk/tool-provider';export const activate=async(host)=>toolProviderContributions(host,{tools:[{definition:${JSON.stringify(declaration.tools[0])},execute:async(input)=>input}]});`,
      );
      const { buildPlugin } = await import(
        "../../../packages/plugin-build/dist/build.mjs"
      );
      await buildPlugin(root);
      const generated = JSON.parse(
        await readFile(join(root, "yomni-manifest.json"), "utf8"),
      );
      expect(generated.declarations.provides.access).toHaveLength(7);
      expect(generated.requiresHost["yomni.services.callerAuthority"]).toBe(1);
      const require = createRequire(import.meta.url);
      const module = require(join(root, "dist/index.cjs"));
      const owner = new AbortController();
      const lifetime = new ResourceLifetime(owner.signal);
      try {
        const contributions = await module.activate({
          pluginId: "example.built-tools",
          signal: lifetime.signal,
          lifetime,
          storagePath: join(root, "storage"),
          grantedPermissions: new Set(),
          withCallPolicy: <T>(_policy: unknown, operation: () => T) =>
            operation(),
        });
        expect(contributions.tools).toBeUndefined();
        expect(Object.keys(contributions.services)).toEqual([
          "example.built-tools.tools",
        ]);
      } finally {
        await lifetime.dispose();
      }
    } finally {
      if (!resolve(root).startsWith(parent + sep + "tool-provider-build-"))
        throw new Error("Unsafe tool provider fixture cleanup");
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);
});
