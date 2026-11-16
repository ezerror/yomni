import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { createRequire } from "node:module";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { ToolContribution } from "@yomni/contracts";
import type { ToolProviderCatalog } from "@yomni/contracts/tool-provider";
import { bindPluginModule } from "../../../packages/plugin-sdk/src/yomni-binding";
import { createDynamicToolProvider } from "../../../packages/plugin-sdk/src/dynamic-tool-provider";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function fixture(
  snapshot: (
    project: string,
  ) =>
    | { revision: string; tools: readonly ToolContribution[] }
    | Promise<{ revision: string; tools: readonly ToolContribution[] }>,
) {
  const root = await mkdtemp(join(tmpdir(), "yomni-dynamic-tool-test-"));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  const require = createRequire(import.meta.url);
  const ownerDirectory = new URL(
    "../../../plugins/agent-tools/",
    import.meta.url,
  );
  const ownerEntry = require.resolve(
    "../../../plugins/agent-tools/dist/index.cjs",
  );
  const ownerManifest = readPluginManifest(ownerDirectory);
  runtime.add({
    manifest: ownerManifest,
    load: async () => {
      delete require.cache[ownerEntry];
      return require(ownerEntry);
    },
  });
  let consumer!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.dynamic",
      name: "Dynamic provider",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      provides: {
        "example.dynamic.tools": {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
        },
      },
      consumes: {
        toolAuthorizations: {
          contract: "yomni.tools.authorizations",
          apiVersion: 1,
          transport: "reference",
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    }),
    load: async () =>
      bindPluginModule({
        activate: async (host) => ({
          services: {
            "example.dynamic.tools": createDynamicToolProvider(host, {
              snapshot: async (context, scope) =>
                snapshot(context?.projectId ?? scope.projectId ?? "global"),
            }),
          },
        }),
      }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.consumer",
      name: "Consumer",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: [
        "yomni.agent-tools.read",
        "yomni.agent-tools.execute",
        "yomni.agent-tools.manage",
      ],
      consumes: {
        tools: {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        catalog: {
          contract: "yomni.agent-tools.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        execution: {
          contract: "yomni.agent-tools.execution",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        management: {
          contract: "yomni.agent-tools.management",
          apiVersion: 1,
          autoBind: true,
        },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        consumer = host;
      },
    }),
  });
  await runtime.reconcile(
    new Set([ownerManifest.id, "example.dynamic", "example.consumer"]),
  );
  expect(runtime.list().filter((row) => row.state === "error")).toEqual([]);
  const client = new AgentToolsClient(consumer.services!);
  await client.setApprovalMode("ask");
  const handle = consumer.services!.tools!;
  const context = (projectId: string) => ({
    projectId,
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
  });
  const catalog = (projectId: string) =>
    handle.call(
      "catalog",
      { context: { projectId, sessionId: "session", runId: "run" } },
      { projectId, sessionId: "session" },
    ) as Promise<ToolProviderCatalog>;
  let sequence = 0;
  const pending = new Map<
    string,
    {
      project: string;
      callId: string;
      executor: Awaited<ReturnType<AgentToolsClient["openExecutor"]>>;
      result: Promise<unknown>;
    }
  >();
  const prepare = async (
    project: string,
    _revision: string,
    input: unknown = {},
  ) => {
    const scope = context(project),
      executor = await client.openExecutor(scope);
    const id = String(++sequence),
      callId = `call-${id}`;
    let settled = false,
      failure: unknown;
    const result = executor
      .execute({ id: callId, name: "echo", input }, scope)
      .then(
        (content) => {
          settled = true;
          const value = JSON.parse(content);
          if (value && typeof value === "object" && value.error) {
            failure = new Error(value.error);
            throw failure;
          }
          return value;
        },
        (error) => {
          settled = true;
          failure = error;
          throw error;
        },
      );
    void result.catch(() => {});
    pending.set(id, { project, callId, executor, result });
    for (;;) {
      if (
        (await client.approvals()).pending.some(
          (request) => request.call.id === callId,
        )
      )
        return { id };
      if (settled) {
        await executor.close();
        throw failure ?? new Error("Preparation ended without approval");
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const execute = async (project: string, _revision: string, id: string) => {
    const operation = pending.get(id);
    if (!operation || operation.project !== project)
      throw new Error("Prepared scope unavailable");
    const approval = (await client.approvals()).pending.find(
      (request) => request.call.id === operation.callId,
    );
    if (approval) await client.resolveApproval(approval.id, true);
    try {
      return await operation.result;
    } finally {
      pending.delete(id);
      await operation.executor.close();
    }
  };
  const close = async () => {
    for (const operation of pending.values()) await operation.executor.close();
    await runtime.close();
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unsafe fixture cleanup");
    await rm(root, { recursive: true, force: true });
  };
  return { runtime: { close }, catalog, prepare, execute };
}
function tool(
  title: string,
  execute: ToolContribution["execute"] = async () => title,
): ToolContribution {
  return {
    definition: {
      id: "echo",
      title,
      description: title,
      inputSchema: { type: "object" },
      requiredPermissions: [],
    },
    execute,
  };
}

it("rejects definition changes that reuse a catalog revision", async () => {
  let title = "before";
  const f = await fixture(() => ({ revision: "fixed", tools: [tool(title)] }));
  try {
    await f.catalog("a");
    title = "after";
    await expect(f.catalog("a")).rejects.toThrow(
      "without a new catalog revision",
    );
  } finally {
    await f.runtime.close();
  }
});

it("keeps scope catalogs independent while rejecting a withdrawn preparation", async () => {
  const revisions = { a: 1, b: 1 };
  const f = await fixture((project) => ({
    revision: `${project}:${revisions[project as "a" | "b"]}`,
    tools: [tool(project)],
  }));
  try {
    const a = await f.catalog("a");
    const prepared = await f.prepare("a", a.revision);
    expect((await f.catalog("b")).definitions[0]?.title).toBe("b");
    expect(await f.execute("a", a.revision, prepared.id)).toBe("a");
    const old = await f.prepare("a", a.revision);
    revisions.a++;
    await f.catalog("a");
    await expect(f.execute("a", a.revision, old.id)).rejects.toThrow(
      "catalog changed",
    );
  } finally {
    await f.runtime.close();
  }
});

it("quiesces an old callback and waits for it to settle before disposing its prepared resource", async () => {
  let revision = 1;
  const entered = gate(),
    release = gate();
  const dispose = vi.fn();
  let signal!: AbortSignal;
  const old: ToolContribution = {
    ...tool("old", async (_input, context) => {
      signal = context.signal;
      entered.resolve();
      await release.promise;
      return "late";
    }),
    prepare: async (input) => ({ input, preview: undefined, dispose }),
  };
  const f = await fixture(() => ({
    revision: String(revision),
    tools: [revision === 1 ? old : tool("new")],
  }));
  try {
    const current = await f.catalog("a");
    const prepared = await f.prepare("a", current.revision);
    const execution = f.execute("a", current.revision, prepared.id);
    void execution.catch(() => {});
    await entered.promise;
    revision++;
    await f.catalog("a");
    expect(signal.aborted).toBe(true);
    expect(dispose).not.toHaveBeenCalled();
    release.resolve();
    await expect(execution).rejects.toThrow();
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
    const next = await f.catalog("a"),
      ready = await f.prepare("a", next.revision);
    expect(await f.execute("a", next.revision, ready.id)).toBe("new");
  } finally {
    release.resolve();
    await f.runtime.close();
  }
});

it("rejects a late prepare callback after its catalog was replaced and disposes the returned resource", async () => {
  let revision = 1;
  const entered = gate(),
    release = gate(),
    dispose = vi.fn();
  const old: ToolContribution = {
    ...tool("old"),
    prepare: async (input) => {
      entered.resolve();
      await release.promise;
      return { input, preview: undefined, dispose };
    },
  };
  const f = await fixture(() => ({
    revision: String(revision),
    tools: [revision === 1 ? old : tool("new")],
  }));
  try {
    const current = await f.catalog("a");
    const pending = f.prepare("a", current.revision);
    void pending.catch(() => {});
    await entered.promise;
    revision++;
    await f.catalog("a");
    release.resolve();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  } finally {
    release.resolve();
    await f.runtime.close();
  }
});
