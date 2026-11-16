import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { tmpdir } from "node:os";
import type {
  PluginContext,
  PluginContributions,
  PluginManifest,
  ServiceHandle,
} from "@yomni/contracts/plugin";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import {
  AGENT_SUPPORT_PROVIDER_CONTRACTS,
  AGENT_SUPPORT_PERMISSIONS,
  type AgentSupportProviderKind,
} from "@yomni/contracts/agent-support";
import { AgentSupportClient } from "@yomni/plugin-sdk/agent-support";
import { agentSupportContributions } from "../../../packages/plugin-sdk/src/agent-support-provider";
import { bindPluginModule } from "../../../packages/plugin-sdk/src/yomni-binding";
import { readPluginManifest } from "./fixtures/plugin-package";
import { pluginPath } from "../tools/workspace-paths.mjs";

const directory = pluginPath("agent-support");
const require = createRequire(import.meta.url);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const bare = (id: string): PluginManifest => ({
  apiVersion: 1,
  id,
  name: id,
  version: "1.0.0",
  main: "embedded",
  permissions: [],
  declarations: {},
});
const permissions = Object.values(AGENT_SUPPORT_PERMISSIONS);
const kinds = Object.keys(
  AGENT_SUPPORT_PROVIDER_CONTRACTS,
) as AgentSupportProviderKind[];

async function fixture(
  contributions: PluginContributions,
  options: {
    sections?: PluginManifest["promptSections"];
    finalize?: (
      client: AgentSupportClient,
      signal: AbortSignal,
    ) => Promise<void>;
    catalogReads?: (pluginId?: string) => void;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "yomni-agent-support-"));
  const manager = readPluginManifest(directory);
  const enabled = new Set([
    manager.id,
    "example.support-source",
    "example.run",
    "example.other",
  ]);
  const startup = new Set([manager.id, "example.run", "example.other"]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  const hosts = new Map<string, PluginContext>();
  const loaded = vi.fn();
  cleanups.push(async () => {
    await runtime.close();
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unsafe Agent support fixture cleanup");
    await rm(root, { recursive: true, force: true });
  });
  runtime.add({
    manifest: manager,
    load: async () => {
      const entry = require.resolve(join(directory, "dist/index.cjs"));
      delete require.cache[entry];
      const module = require(
        entry,
      ) as import("@yomni/contracts/plugin").PluginModule;
      if (!options.catalogReads) return module;
      return {
        ...module,
        activate: async (host: PluginContext) => {
          const observed = Object.create(host) as PluginContext;
          Object.defineProperty(observed, "catalog", {
            value: {
              get revision() {
                return host.catalog!.revision;
              },
              list(pluginId?: string) {
                options.catalogReads!(pluginId);
                return host.catalog!.list(pluginId);
              },
              changes: (signal?: AbortSignal) => host.catalog!.changes(signal),
            },
          });
          return module.activate(observed);
        },
      };
    },
  });
  runtime.add({
    manifest: parsePluginManifest({
      ...bare("example.support-source"),
      permissions,
      optionalPermissions: permissions,
      ...(options.sections ? { promptSections: options.sections } : {}),
      provides: Object.fromEntries(
        kinds.map((kind) => [
          `example.support-source.agent-support.${kind}`,
          AGENT_SUPPORT_PROVIDER_CONTRACTS[kind],
        ]),
      ),
    }),
    load: async () => {
      loaded();
      return bindPluginModule({
        activate: async (host) =>
          agentSupportContributions(host, contributions),
      });
    },
  });
  for (const id of ["example.run", "example.other"])
    runtime.add({
      manifest: {
        ...bare(id),
        permissions,
        consumes: Object.fromEntries(
          Object.values(manager.provides ?? {}).map((offer) => [
            {
              "yomni.agent-support.context": "context",
              "yomni.agent-support.prompts": "prompts",
              "yomni.agent-support.hooks": "hooks",
              "yomni.agent-support.lifecycle": "lifecycle",
              "yomni.agent-support.changes": "changes",
              "yomni.agent-support.cleanup-catalog": "cleanupCatalog",
              "yomni.agent-support.cleanups": "cleanups",
              "yomni.agent-support.observations": "observations",
              "yomni.agent-support.workspace-preparation": "workspace",
            }[offer.contract]!,
            { ...offer, autoBind: true },
          ]),
        ),
      },
      load: async () => ({
        activate: async (host) => {
          hosts.set(id, host);
          if (id === "example.run" && options.finalize)
            host.lifetime.finalize((lease) =>
              options.finalize!(
                new AgentSupportClient(host.services!),
                lease.signal,
              ),
            );
        },
      }),
    });
  await runtime.reconcile(enabled, {}, startup);
  expect(
    runtime
      .list()
      .filter((entry) => startup.has(entry.manifest.id))
      .map((entry) => [entry.manifest.id, entry.state, entry.error]),
  ).toEqual(
    expect.arrayContaining([
      [manager.id, "active", undefined],
      ["example.run", "active", undefined],
      ["example.other", "active", undefined],
    ]),
  );
  const client = (id = "example.run", sessionId = "session") =>
    new AgentSupportClient(hosts.get(id)!.services!).withScope({ sessionId });
  const context = (sessionId = "session", runId = "run") => ({
    sessionId,
    runId,
    query: sessionId,
    maxChars: 1000,
  });
  return { root, runtime, enabled, startup, loaded, client, context };
}

describe("Agent support owner through ordinary services", () => {
  it("reuses provider declarations while checking immediate availability through owner lookups", async () => {
    const reads = vi.fn<(pluginId?: string) => void>();
    const provide = vi.fn(async () => [
      { id: "context", text: "Current context" },
    ]);
    const f = await fixture(
      { contextProviders: [{ provide }] },
      { catalogReads: reads },
    );
    await f.client().collectContext(f.context());
    await Promise.resolve();
    reads.mockClear();
    expect(await f.client().collectContext(f.context())).toMatchObject([
      { text: "Current context" },
    ]);
    expect(reads.mock.calls.filter(([id]) => id === undefined)).toHaveLength(0);
    expect(
      reads.mock.calls.some(([id]) => id === "example.support-source"),
    ).toBe(true);
    f.enabled.delete("example.support-source");
    expect(await f.client().collectContext(f.context())).toEqual([]);
    expect(provide).toHaveBeenCalledTimes(2);
  });
  it("keeps local context when another optional source is unavailable", async () => {
    const f = await fixture({
      contextProviders: [
        {
          provide: async () => {
            throw new Error("Remote workspace is offline");
          },
        },
        { provide: async () => [{ id: "local-memory", text: "Local memory" }] },
      ],
    });
    expect(
      await f.client().collectContext({
        ...f.context(),
        workspacePath: "ssh://offline/workspace",
      }),
    ).toMatchObject([{ id: "local-memory", text: "Local memory" }]);
  });
  it("inspects published original policies without calling editors or a Run provider", async () => {
    const edits = vi.fn(async () => []);
    const f = await fixture(
      {
        promptPolicy: { id: "policy", text: "Original policy" },
        promptEditor: { edits },
      },
      {
        sections: [
          {
            id: "guide",
            description: "Guidance",
            mode: "static",
            text: "Original guidance",
          },
        ],
      },
    );
    expect(await f.client().inspectPromptDocuments()).toEqual([
      {
        owner: "example.support-source",
        id: "policy",
        text: "Original policy",
        kind: "base",
      },
      expect.objectContaining({
        owner: "example.support-source",
        id: "guide",
        text: "Original guidance",
        kind: "guidance",
      }),
    ]);
    expect(edits).not.toHaveBeenCalled();
  });
  it("runs without projects and keeps concurrent context and prompt collection isolated", async () => {
    const calls: { sessionId: string; projectId?: string }[] = [];
    const f = await fixture(
      {
        contextProviders: [
          {
            provide: async (request) => {
              calls.push(request);
              await Promise.resolve();
              return [{ owner: "ignored", id: "query", text: request.query }];
            },
          },
        ],
        promptSections: [
          {
            id: "dynamic",
            provide: async (request) => `session:${request.sessionId}`,
          },
        ],
        promptEditor: {
          edits: async () => [
            {
              owner: "example.runtime",
              id: "base",
              originalText: "original",
              text: "edited",
            },
            {
              owner: "example.runtime",
              id: "runtime",
              originalText: "runtime",
              text: "must not replace",
            },
          ],
        },
      },
      {
        sections: [
          {
            id: "static",
            description: "Static guidance",
            mode: "static",
            text: "guide",
          },
          {
            id: "dynamic",
            description: "Session guidance",
            mode: "dynamic",
            when: { anyToolAvailable: ["read"] },
          },
        ],
      },
    );
    expect(f.loaded).not.toHaveBeenCalled();
    const [first, second] = await Promise.all([
      f.client().collectContext(f.context()),
      f.client("example.run", "other").collectContext(f.context("other")),
    ]);
    expect(first).toEqual([
      { owner: "example.support-source", id: "query", text: "session" },
    ]);
    expect(second).toEqual([
      { owner: "example.support-source", id: "query", text: "other" },
    ]);
    expect(calls.every((call) => call.projectId === undefined)).toBe(true);
    expect(f.loaded).toHaveBeenCalledOnce();
    const sections = await f.client().collectPromptSections({
      sessionId: "session",
      runId: "run",
      availableToolIds: ["read"],
    });
    expect(sections.map((section) => section.text)).toEqual([
      "guide",
      "session:session",
    ]);
    const blocks = await f.client().transformPromptDocument(
      [
        {
          owner: "example.runtime",
          id: "base",
          kind: "base",
          text: "original",
        },
        {
          owner: "example.runtime",
          id: "runtime",
          kind: "runtime",
          text: "runtime",
        },
      ],
      { sessionId: "session", runId: "run" },
    );
    expect(blocks?.map((block) => block.text)).toEqual(["edited", "runtime"]);
    await expect(
      f.client().collectContext(f.context("foreign")),
    ).rejects.toThrow("calling scope");
    expect(
      f.runtime.list().some((entry) => entry.manifest.id.includes("project")),
    ).toBe(false);
  });

  it("transports hook decisions and lifecycle events as data", async () => {
    const created = vi.fn(async (_event: unknown) => {}),
      finished = vi.fn(async (_event: unknown) => {});
    const f = await fixture({
      runHooks: [
        {
          id: "guard",
          beforePrompt: async (request) =>
            request.content === "blocked" ? "Choose another prompt" : true,
          sessionCreated: created,
          runFinished: finished,
        },
      ],
    });
    expect(
      await f.client().beforePrompt({
        sessionId: "session",
        runId: "run",
        content: "blocked",
        queued: false,
      }),
    ).toEqual({ allowed: false, reason: "Choose another prompt" });
    expect(
      await f.client().beforePrompt({
        sessionId: "session",
        runId: "run",
        content: "allowed",
        queued: true,
      }),
    ).toEqual({ allowed: true });
    await f.client().sessionCreated({ sessionId: "session", runId: "run" });
    await f
      .client()
      .runFinished({ sessionId: "session", runId: "run", status: "completed" });
    expect(created.mock.calls[0]![0]).toMatchObject({
      sessionId: "session",
      runId: "run",
    });
    expect(finished).toHaveBeenCalledOnce();
  });

  it("retains changes after begin returns, rejects another caller and completes before graph disposal", async () => {
    const dispose = vi.fn(),
      finish = vi.fn(async () => ({
        panelId: "example.support-source.changes",
        resource: "review",
        files: [
          {
            path: "file.txt",
            status: "modified" as const,
            added: 1,
            removed: 0,
          },
        ],
        added: 1,
        removed: 0,
      }));
    let id = "";
    let completion: readonly unknown[] = [];
    const f = await fixture(
      { runChanges: { begin: async () => ({ finish, dispose }) } },
      {
        finalize: async (client, signal) => {
          if (id)
            completion = await client
              .withScope({ sessionId: "session", signal })
              .finishChanges(id);
        },
      },
    );
    ({ id } = await f
      .client()
      .beginChanges({ sessionId: "session", runId: "run" }));
    expect(dispose).not.toHaveBeenCalled();
    await expect(f.client("example.other").finishChanges(id)).rejects.toThrow(
      "calling plugin",
    );
    await expect(
      f.client("example.run", "foreign").disposeChanges(id),
    ).rejects.toThrow("calling plugin");
    await f.runtime.close();
    expect(completion).toMatchObject([
      { owner: "example.support-source", runId: "run", added: 1 },
    ]);
    expect(finish).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("quarantines pending cleanup, delivers it idempotently, and supports non-model observers", async () => {
    const cleanup = vi.fn(async () => {}),
      observed = vi.fn(async () => {});
    const f = await fixture({
      contextProviders: [
        {
          provide: async () => [
            { owner: "ignored", id: "context", text: "context" },
          ],
        },
      ],
      sessionDeleted: cleanup,
      runCompleted: observed,
    });
    expect(await f.client().cleanupOwners()).toEqual([
      "example.support-source",
    ]);
    await f.client().setPendingCleanups(["example.support-source"]);
    expect(await f.client().collectContext(f.context())).toEqual([]);
    expect(
      await f.client().deliverCleanup("example.support-source", {
        sessionId: "session",
        forgetDerivedData: true,
      }),
    ).toBe(true);
    expect(cleanup).toHaveBeenCalledOnce();
    await f.client().setPendingCleanups([]);
    expect(await f.client().pendingCleanupOwners()).toEqual([]);
    expect(await f.client().observationOwners()).toEqual([
      "example.support-source",
    ]);
    expect(
      await f.client().deliverObservation(
        "example.support-source",
        { sessionId: "session", runId: "run", messages: [] },
        {
          binding: {
            provider: "example.runs",
            service: "example.runs.generation",
          },
          token: "not-used",
        },
      ),
    ).toBe("done");
    expect(observed).toHaveBeenCalledOnce();
  });

  it("preserves cleanup quarantine when its owner is stopped and restarted", async () => {
    const f = await fixture({
      contextProviders: [
        {
          provide: async () => [
            { owner: "ignored", id: "context", text: "private" },
          ],
        },
      ],
    });
    await f.client().setPendingCleanups(["example.support-source"]);
    f.enabled.delete("yomni.agent-support");
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    f.enabled.add("yomni.agent-support");
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect(await f.client().pendingCleanupOwners()).toEqual([
      "example.support-source",
    ]);
    expect(await f.client().collectContext(f.context())).toEqual([]);
    await f.client().setPendingCleanups([]);
    expect(await f.client().collectContext(f.context())).toMatchObject([
      { text: "private" },
    ]);
  });

  it("revokes old captures when a provider is replaced without calling its new instance", async () => {
    const dispose = vi.fn(),
      finish = vi.fn(async () => undefined);
    const f = await fixture({
      contextProviders: [{ provide: async () => [] }],
      runChanges: { begin: async () => ({ finish, dispose }) },
    });
    const capture = await f
      .client()
      .beginChanges({ sessionId: "session", runId: "run" });
    f.enabled.delete("example.support-source");
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    expect(dispose).toHaveBeenCalledOnce();
    f.enabled.add("example.support-source");
    await f.runtime.reconcile(f.enabled, {}, f.startup);
    await f.client().collectContext(f.context());
    expect(f.loaded).toHaveBeenCalledTimes(2);
    expect(await f.client().finishChanges(capture.id)).toEqual([]);
    expect(finish).not.toHaveBeenCalled();
    await f.client().disposeChanges(capture.id);
  });

  it("disposes a late change capture after its begin request is cancelled", async () => {
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispose = vi.fn();
    const f = await fixture({
      runChanges: {
        begin: async () => {
          enter();
          await waiting;
          return { finish: async () => undefined, dispose };
        },
      },
    });
    const controller = new AbortController();
    const pending = f
      .client()
      .withScope({ sessionId: "session", signal: controller.signal })
      .beginChanges({ sessionId: "session", runId: "run" });
    await entered;
    controller.abort(new Error("Request cancelled"));
    await expect(pending).rejects.toThrow("Request cancelled");
    expect(dispose).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
  });

  it("reports an actual provider cleanup failure to the resource owner", async () => {
    const f = await fixture({
      runChanges: {
        begin: async () => ({
          finish: async () => undefined,
          dispose: () => {
            throw new Error("Capture cleanup failed");
          },
        }),
      },
    });
    const capture = await f
      .client()
      .beginChanges({ sessionId: "session", runId: "run" });
    await expect(f.client().disposeChanges(capture.id)).rejects.toThrow(
      "did not close cleanly",
    );
    await f.client().disposeChanges(capture.id);
  });

  it("pins workspace plans to caller and run and streams preparation with backpressure", async () => {
    const f = await fixture({
      composer: [
        {
          id: "example.support-source.workspace",
          title: "Workspace",
          kind: "action",
          requiredPermissions: [],
          workspacePreparation: {
            plan: async () => ({
              title: "Prepare workspace",
              completedTitle: "Workspace ready",
            }),
            prepare: async (_context, report) => {
              await report({ label: "Preparing" });
              await report({ label: "Ready" });
              return { resourceId: "resource", path: "workspace" };
            },
          },
        },
      ],
    });
    const request = { sessionId: "session", runId: "run" };
    const plan = await f.client().workspacePlan(request);
    expect(plan!.id).not.toBe("example.support-source.workspace");
    await expect(
      f.client("example.other").prepareWorkspace(plan!.id, request).next(),
    ).rejects.toThrow("calling plugin");
    await expect(
      f
        .client()
        .prepareWorkspace(plan!.id, { ...request, runId: "foreign" })
        .next(),
    ).rejects.toThrow("another run");
    const events = [];
    for await (const event of f.client().prepareWorkspace(plan!.id, request))
      events.push(event);
    expect(events).toEqual([
      { type: "progress", label: "Preparing" },
      { type: "progress", label: "Ready" },
      { type: "result", resourceId: "resource", path: "workspace" },
    ]);
    await expect(
      f.client().prepareWorkspace(plan!.id, request).next(),
    ).rejects.toThrow("unavailable");
  });
});
