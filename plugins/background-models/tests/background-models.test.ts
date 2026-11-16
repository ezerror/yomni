import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import type {
  PluginManifest,
  ServiceHandle,
  PluginContext,
} from "@yomni/contracts/plugin";
import type { ModelProfile } from "@yomni/contracts/model-profiles";
import { PluginRuntime, parsePluginPackage } from "@yomni/plugin-host";
import { __bindPluginModule } from "@yomni/plugin-sdk";
import { BackgroundModelsClient } from "../../../packages/plugin-sdk/src/background-models";
import modelsPackage from "../../models/package.json";
import modelsDeclaration from "../../models/yomni-manifest.json";
import { activate as models } from "../../models/src/index";
import apiPackage from "../../model-api/package.json";
import apiDeclaration from "../../model-api/yomni-manifest.json";
import { activate as api } from "../../model-api/src/index";
import pkg from "../package.json";
import declaration from "../yomni-manifest.json";
import { activate } from "../src/index";

const modelsManifest = parsePluginPackage(
  modelsPackage,
  modelsDeclaration,
).manifest;
const apiManifest = parsePluginPackage(apiPackage, apiDeclaration).manifest;
const backgroundManifest = parsePluginPackage(pkg, declaration).manifest;
const cleanups: (() => Promise<void>)[] = [];
const nativeFetch = globalThis.fetch;
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});
const bare = (id: string): PluginManifest => ({
  apiVersion: 1,
  id,
  name: id,
  version: "1.0.0",
  main: "test.js",
  permissions: [],
  declarations: {},
});
const contract = (name: string) => ({
  contract: name,
  apiVersion: 1,
  autoBind: true,
});
async function fixture(options: { secondApi?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "yomni-background-owner-"));
  const enabled = new Set([
    modelsManifest.id,
    apiManifest.id,
    backgroundManifest.id,
    "test.secure",
    "test.consumer",
    "test.other",
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  cleanups.push(async () => {
    await runtime.close();
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unsafe cleanup");
    await rm(root, { recursive: true, force: true });
  });
  runtime.add({
    manifest: {
      ...bare("test.secure"),
      permissions: ["yomni.storage.read", "yomni.storage.write"],
      provides: {
        "test.secure.storage": contract("yomni.platform.secure-storage"),
      },
    },
    load: async () => ({
      activate: async () => ({
        services: {
          "test.secure.storage": {
            ...contract("yomni.platform.secure-storage"),
            methods: {
              status: {
                requiredPermissions: ["yomni.storage.read"],
                call: async () => ({ available: true }),
              },
              encrypt: {
                requiredPermissions: ["yomni.storage.write"],
                call: async (input) => ({
                  ciphertext: Buffer.from(
                    (input as { value: string }).value,
                  ).toString("base64"),
                }),
              },
              decrypt: {
                requiredPermissions: ["yomni.storage.read"],
                call: async (input) => ({
                  value: Buffer.from(
                    (input as { ciphertext: string }).ciphertext,
                    "base64",
                  ).toString(),
                }),
              },
            },
          },
        },
      }),
    }),
  });
  runtime.add({
    manifest: modelsManifest,
    load: async () => ({ activate: models }),
  });
  runtime.add({
    manifest: apiManifest,
    load: async () => __bindPluginModule({ activate: api }),
  });
  if (options.secondApi) {
    const second = JSON.parse(
      JSON.stringify(apiManifest).replaceAll(
        "yomni.model-api",
        "test.second-api",
      ),
    ) as PluginManifest;
    enabled.add(second.id);
    runtime.add({
      manifest: second,
      load: async () => __bindPluginModule({ activate: api }),
    });
  }
  runtime.add({
    manifest: backgroundManifest,
    load: async () => ({ activate }),
  });
  let actor!: PluginContext;
  const handles: Record<string, Readonly<Record<string, ServiceHandle>>> = {};
  for (const id of ["test.consumer", "test.other"])
    runtime.add({
      manifest: {
        ...bare(id),
        permissions: [
          "yomni.models.read",
          "yomni.models.write",
          "yomni.models.use",
          "yomni.models.generate",
        ],
        consumes: {
          operations: contract("yomni.models.operations"),
          profiles: contract("yomni.models.profiles"),
          selection: contract("yomni.models.selection"),
          catalog: contract("yomni.background-models.catalog"),
          inference: contract("yomni.background-models.inference"),
          workers: {
            ...contract("yomni.background-models.workers"),
            transport: "reference",
          },
        },
      },
      load: async () => ({
        activate: async (host) => {
          handles[id] = host.services!;
          if (id === "test.consumer") actor = host;
        },
      }),
    });
  await runtime.reconcile(enabled);
  for (const entry of runtime
    .list()
    .filter((row) => enabled.has(row.manifest.id)))
    expect([entry.manifest.id, entry.state, entry.error]).toEqual([
      entry.manifest.id,
      "active",
      undefined,
    ]);
  const save = async (
    purpose: "chat" | "embedding" = "chat",
    provider = apiManifest.id,
    model = "fixture",
  ) =>
    handles["test.consumer"]!.operations!.call("save", {
      name: `${purpose} ${provider}`,
      protocol: "openai-chat",
      baseUrl: `https://${provider}.example/v1`,
      apiKey: `secret:${provider}`,
      purpose,
      models: [model],
      defaultModel: model,
      runtimeProvider: { owner: provider, id: "api" },
      modelConfigurations: { [model]: { reasoningEfforts: ["none", "high"] } },
      modelBudgets: { [model]: { maxOutputTokens: 64 } },
    }) as Promise<ModelProfile>;
  const client = (id = "test.consumer") =>
    new BackgroundModelsClient(handles[id]!);
  return { runtime, enabled, handles, save, client, actor };
}
const sse = (text: string) =>
  new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );

describe("background model owner over real model services", () => {
  it("uses each explicit published provider despite ambiguous inference auto-binding, preserving tool-free budgets and credentials", async () => {
    const f = await fixture({ secondApi: true });
    const first = await f.save();
    const second = await f.save("chat", "test.second-api");
    const fetcher = vi.fn(async (url: unknown) =>
      sse(String(url).includes("second-api") ? "second" : "first"),
    );
    vi.stubGlobal("fetch", fetcher);
    const rows = await f.client().listTextModels();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      reasoningEfforts: ["none", "high"],
      supportsExtraBody: true,
    });
    expect(
      await f.client().complete({
        modelId: `${first.id}/fixture`,
        prompt: "hello",
        maxOutputTokens: 20,
        responseFormat: "json",
        extraBody: { temperature: 0.2 },
      }),
    ).toMatchObject({
      text: "first",
      usage: { inputTokens: 7, outputTokens: 2 },
    });
    expect(
      await f.client().complete({
        modelId: `${second.id}/fixture`,
        prompt: "world",
        reasoningEffort: "high",
      }),
    ).toMatchObject({ text: "second" });
    const firstRequest = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(new Headers(firstRequest[1].headers).get("authorization")).toBe(
      "Bearer secret:yomni.model-api",
    );
    const body = JSON.parse(String(firstRequest[1].body));
    expect(body).toMatchObject({ model: "fixture", temperature: 0.2 });
    expect(body.max_tokens ?? body.max_completion_tokens).toBe(20);
    expect(body.tools ?? []).toEqual([]);
    expect(JSON.stringify(body.messages)).toContain("Return only valid JSON");
    expect(JSON.stringify(rows)).not.toContain("secret:");
    // A completed per-operation selection never rewrites the alias's global binding.
    expect(
      f.runtime
        .serviceConnections(backgroundManifest.id)
        .find((row) => row.alias === "inference")?.binding,
    ).toBeUndefined();
  });
  it("keeps inference request validation and propagates cancellation to the selected transport", async () => {
    const f = await fixture();
    const profile = await f.save();
    const fetcher = vi.fn(
      async (_url: unknown, input: RequestInit) =>
        new Promise<Response>((_, reject) =>
          input.signal!.addEventListener(
            "abort",
            () => reject(input.signal!.reason),
            { once: true },
          ),
        ),
    );
    vi.stubGlobal("fetch", fetcher);
    await expect(
      f.client().complete({
        modelId: `${profile.id}/fixture`,
        prompt: "hello",
        extraBody: { tools: [] },
      }),
    ).rejects.toThrow("request fields");
    expect(fetcher).not.toHaveBeenCalled();
    const cancelled = new AbortController();
    const pending = f
      .client()
      .complete(
        { modelId: `${profile.id}/fixture`, prompt: "hello" },
        cancelled.signal,
      )
      .catch((error) => error);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    cancelled.abort(new Error("caller cancelled"));
    expect(await pending).toBeInstanceOf(Error);
    expect(fetcher.mock.calls[0]![1].signal!.aborted).toBe(true);
  });
  it("selects embedding transport refs, validates result indices and never returns configured credentials", async () => {
    const f = await fixture();
    const profile = await f.save("embedding", apiManifest.id, "vectors");
    const fetcher = vi.fn(async (_url: string | URL | Request) =>
      Response.json({
        data: [
          { index: 1, embedding: [3, 4] },
          { index: 0, embedding: [1, 2] },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    expect(await f.client().listEmbeddings()).toMatchObject([
      { id: `${profile.id}/vectors` },
    ]);
    expect(
      await f.client().embed(`${profile.id}/vectors`, ["one", "two"]),
    ).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(String(fetcher.mock.calls[0]![0])).toBe(
      "https://yomni.model-api.example/v1/embeddings",
    );
    fetcher.mockResolvedValueOnce(
      Response.json({
        data: [
          { index: 0, embedding: [1] },
          { index: 0, embedding: [2] },
        ],
      }),
    );
    await expect(
      f.client().embed(`${profile.id}/vectors`, ["one", "two"]),
    ).rejects.toThrow("indices");
    fetcher.mockResolvedValueOnce(
      Response.json({
        data: [
          { index: 0, embedding: [1] },
          { index: 1, embedding: [2, 3] },
        ],
      }),
    );
    await expect(
      f.client().embed(`${profile.id}/vectors`, ["one", "two"]),
    ).rejects.toThrow("dimensions");
  });
  it("keeps each loopback lease alive after its RPC closes, revokes only the stopped caller, and fences old provider generations", async () => {
    const f = await fixture();
    const profile = await f.save();
    const fetcher = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) =>
        String(url).startsWith("http://127.0.0.1:")
          ? nativeFetch(url, init)
          : Response.json({ model: JSON.parse(String(init?.body)).model }),
    );
    vi.stubGlobal("fetch", fetcher);
    const setup = new AbortController();
    const first = await f.client().lease(`${profile.id}/fixture`, setup.signal);
    const second = await f.client("test.other").lease(`${profile.id}/fixture`);
    setup.abort();
    expect(first.signal.aborted).toBe(false);
    expect(first.apiKey).not.toBe("secret:yomni.model-api");
    expect(
      (
        await nativeFetch(`${first.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { authorization: "Bearer wrong" },
          body: "{}",
        })
      ).status,
    ).toBe(401);
    const response = await nativeFetch(`${first.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${first.apiKey}` },
      body: JSON.stringify({ model: "override", messages: [] }),
    });
    expect(await response.json()).toEqual({ model: "fixture" });
    expect(
      new Headers(fetcher.mock.calls.at(-1)![1]?.headers).get("authorization"),
    ).toBe("Bearer secret:yomni.model-api");
    f.enabled.delete("test.consumer");
    await f.runtime.reconcile(f.enabled);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    await first.release();
    f.enabled.add("test.consumer");
    await f.runtime.reconcile(f.enabled);
    expect(first.signal.aborted).toBe(true);
    f.enabled.delete(apiManifest.id);
    await f.runtime.reconcile(f.enabled);
    expect(second.signal.aborted).toBe(true);
    expect(f.runtime.available(backgroundManifest.id)).toBe(true);
    await expect(f.client().lease(`${profile.id}/fixture`)).rejects.toThrow();
    f.enabled.add(apiManifest.id);
    await f.runtime.reconcile(f.enabled);
    const current = await f.client().lease(`${profile.id}/fixture`);
    expect(current.signal.aborted).toBe(false);
    expect(second.signal.aborted).toBe(true);
    const release = current.release();
    expect(current.release()).toBe(release);
    await release;
    expect(current.signal.aborted).toBe(true);
    await expect(
      nativeFetch(`${current.baseUrl}/chat/completions`, { method: "POST" }),
    ).rejects.toThrow();
  });
  it("does not admit undeclared references or methods outside the caller's granted permission boundary", async () => {
    const f = await fixture();
    const reader = "test.reader";
    let handles: Readonly<Record<string, ServiceHandle>> = {};
    f.enabled.add(reader);
    f.runtime.add({
      manifest: {
        ...bare(reader),
        permissions: ["yomni.models.read"],
        consumes: {
          catalog: contract("yomni.background-models.catalog"),
          inference: {
            ...contract("yomni.background-models.inference"),
            optional: true,
          },
        },
      },
      load: async () => ({
        activate: async (host) => {
          handles = host.services!;
        },
      }),
    });
    await f.runtime.reconcile(f.enabled);
    expect(await handles.catalog!.call("listTextModels", {})).toEqual([]);
    expect(handles.inference).toBeUndefined();
  });
});

it("rejects restricted completion, embedding and worker leases before any transport request", async () => {
  const f = await fixture();
  const chat = await f.save(),
    embedding = await f.save("embedding");
  const fetcher = vi.fn(async () => sse("must not send"));
  vi.stubGlobal("fetch", fetcher);
  for (const policy of [
    { readOnly: true },
    { permissionBudget: ["yomni.models.read"] },
  ]) {
    await expect(
      f.actor.withCallPolicy!(policy, () =>
        f.client().complete({ modelId: chat.id + "/fixture", prompt: "hello" }),
      ),
    ).rejects.toMatchObject({ code: "PERMISSION" });
    await expect(
      f.actor.withCallPolicy!(policy, () =>
        f.client().embed(embedding.id + "/fixture", ["hello"]),
      ),
    ).rejects.toMatchObject({ code: "PERMISSION" });
    await expect(
      f.actor.withCallPolicy!(policy, () =>
        f.client().lease(chat.id + "/fixture"),
      ),
    ).rejects.toMatchObject({ code: "PERMISSION" });
  }
  expect(fetcher).not.toHaveBeenCalled();
});
