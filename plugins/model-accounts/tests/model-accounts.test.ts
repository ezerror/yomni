import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import type { CredentialStore, MutableModels } from "@earendil-works/pi-ai";
import type {
  PluginManifest,
  ServiceHandle,
  PluginContext,
} from "@yomni/contracts/plugin";
import type { VendorLoginEvent } from "@yomni/contracts/model-accounts";
import type { ModelProfile } from "@yomni/contracts/model-profiles";
import type { ModelWorkerTransportLease } from "@yomni/contracts/model-background-transport";
import type { ModelInferenceEvent } from "@yomni/contracts/model-inference";
import { PluginRuntime, parsePluginPackage } from "@yomni/plugin-host";
import { __bindPluginModule } from "@yomni/plugin-sdk";
import { ModelAccountsClient } from "../../../packages/plugin-sdk/src/model-accounts";
import { AccountStore } from "../src/account-store";
import { AccountService } from "../src/account-service";
import modelsPackage from "../../models/package.json";
import modelsDeclaration from "../../models/yomni-manifest.json";
import { activate as models } from "../../models/src/index";
import { ModelProviders } from "../../models/src/providers";
import pkg from "../package.json";
import declaration from "../yomni-manifest.json";
import { activate } from "../src/index";

const fake = vi.hoisted(() => ({
  create: undefined as
    | undefined
    | ((credentials: CredentialStore) => MutableModels),
}));
vi.mock("@earendil-works/pi-ai/providers/all", () => ({
  builtinModels: ({ credentials }: { credentials: CredentialStore }) =>
    fake.create!(credentials),
}));

const owner = parsePluginPackage(modelsPackage, modelsDeclaration).manifest;
const provider = parsePluginPackage(pkg, declaration).manifest;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.unstubAllGlobals();
});
const base = (id: string): PluginManifest => ({
  apiVersion: 1,
  id,
  name: id,
  version: "1.0.0",
  main: "test.js",
  declarations: {},
  permissions: [],
});
const model = {
  id: "fixture-model",
  name: "Fixture",
  provider: "fixture",
  api: "openai-completions" as const,
  baseUrl: "https://fixture.invalid/v1",
  reasoning: false,
  input: ["text", "image"] as ("text" | "image")[],
  contextWindow: 100_000,
  maxTokens: 1000,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  compat: {
    supportsStore: false,
    supportsDeveloperRole: false,
    maxTokensField: "max_tokens" as const,
  },
};
function factory(
  credentials: CredentialStore,
  vendorId = "fixture",
): MutableModels {
  const served =
    vendorId === "openai-codex"
      ? { ...model, provider: vendorId, api: "openai-codex-responses" as const }
      : model;
  return {
    getProviders: () => [
      { id: vendorId, name: "Fixture", auth: { oauth: { name: "Fixture" } } },
    ],
    getProvider: (id: string) =>
      id === vendorId
        ? { id, name: "Fixture", auth: { oauth: { name: "Fixture" } } }
        : undefined,
    getModel: (_provider: string, id: string) =>
      id === model.id ? served : undefined,
    getAvailable: async () => [served],
    getAuth: async () => {
      const credential = await credentials.read(vendorId);
      return credential?.type === "oauth"
        ? { source: "OAuth", auth: { apiKey: credential.access } }
        : undefined;
    },
    refresh: async () => ({ errors: new Map(), aborted: false }),
    async login(
      id: string,
      _kind: string,
      interaction: {
        signal: AbortSignal;
        notify(event: unknown): void;
        prompt(input: unknown): Promise<string>;
      },
    ) {
      interaction.notify({
        type: "auth_url",
        url: "https://fixture.invalid/login",
      });
      const value = await interaction.prompt({
        type: "secret",
        message: "Sign-in code",
      });
      interaction.signal.throwIfAborted();
      await credentials.modify(id, async () => ({
        type: "oauth",
        access: value,
        refresh: value,
        expires: Date.now() + 3600_000,
      }));
    },
    async *streamSimple(_model: unknown, context: never, options: never) {
      const credential = await credentials.read(vendorId);
      if (credential?.type !== "oauth") throw new Error("Sign in again");
      const api = await import("@earendil-works/pi-ai/api/openai-completions");
      yield* api.stream(model, context, {
        ...(options as object),
        apiKey: credential.access,
      });
    },
  } as unknown as MutableModels;
}
async function fixture(secure = true, vendorId = "fixture") {
  fake.create = vi.fn((credentials) => factory(credentials, vendorId));
  const root = await mkdtemp(join(tmpdir(), "yomni-model-accounts-"));
  const enabled = new Set([
    owner.id,
    provider.id,
    "test.platform",
    "test.consumer",
    "test.other",
    "test.observer",
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  cleanups.push(async () => {
    await runtime.close();
    const checked = relative(tmpdir(), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe cleanup");
    await rm(root, { recursive: true, force: true });
  });
  const opened: string[] = [];
  runtime.add({
    manifest: {
      ...base("test.platform"),
      permissions: [
        "yomni.storage.read",
        "yomni.storage.write",
        "yomni.process.spawn",
      ],
      provides: {
        ...(secure
          ? {
              "test.platform.secure": {
                contract: "yomni.platform.secure-storage",
                apiVersion: 1,
              },
            }
          : {}),
        "test.platform.shell": {
          contract: "yomni.platform.shell",
          apiVersion: 1,
        },
      },
    },
    load: async () =>
      __bindPluginModule({
        activate: async () => ({
          services: {
            ...(secure
              ? {
                  "test.platform.secure": {
                    contract: "yomni.platform.secure-storage",
                    apiVersion: 1,
                    methods: {
                      status: {
                        requiredPermissions: ["yomni.storage.read"],
                        call: async () => ({ available: true }),
                      },
                      encrypt: {
                        requiredPermissions: ["yomni.storage.write"],
                        call: async (input: unknown) => ({
                          ciphertext: Buffer.from(
                            (input as { value: string }).value,
                          ).toString("base64"),
                        }),
                      },
                      decrypt: {
                        requiredPermissions: ["yomni.storage.read"],
                        call: async (input: unknown) => ({
                          value: Buffer.from(
                            (input as { ciphertext: string }).ciphertext,
                            "base64",
                          ).toString(),
                        }),
                      },
                    },
                  },
                }
              : {}),
            "test.platform.shell": {
              contract: "yomni.platform.shell",
              apiVersion: 1,
              methods: {
                openExternal: {
                  requiredPermissions: ["yomni.process.spawn"],
                  call: async (input: unknown) => {
                    opened.push((input as { url: string }).url);
                  },
                },
              },
            },
          },
        }),
      }),
  });
  runtime.add({
    manifest: owner,
    load: async () => __bindPluginModule({ activate: models }),
  });
  runtime.add({
    manifest: provider,
    load: async () => __bindPluginModule({ activate }),
  });
  let actor!: PluginContext;
  const consumers = new Map<string, Readonly<Record<string, ServiceHandle>>>();
  let projectedProfiles: ServiceHandle;
  runtime.add({
    manifest: {
      ...base("test.observer"),
      permissions: ["yomni.models.read"],
      consumes: {
        profiles: {
          contract: "yomni.models.profiles",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
    load: async () =>
      __bindPluginModule({
        activate: async (context) => {
          projectedProfiles = context.services!.profiles!;
        },
      }),
  });
  for (const id of ["test.consumer", "test.other"])
    runtime.add({
      manifest: {
        ...base(id),
        permissions: [
          "yomni.model-accounts.read",
          "yomni.model-accounts.write",
          "yomni.models.read",
          "yomni.models.use",
          "yomni.models.generate",
        ],
        consumes: {
          catalog: {
            contract: "yomni.models.accounts",
            apiVersion: 1,
            autoBind: true,
          },
          operations: {
            contract: "yomni.models.account-operations",
            apiVersion: 1,
            autoBind: true,
          },
          login: {
            contract: "yomni.models.account-login",
            apiVersion: 1,
            autoBind: true,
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
          inference: {
            contract: "yomni.models.inference",
            apiVersion: 1,
            autoBind: true,
          },
          workerTransport: {
            contract: "yomni.models.worker-transport",
            apiVersion: 1,
            transport: "reference",
            autoBind: true,
          },
        },
      },
      load: async () =>
        __bindPluginModule({
          activate: async (context) => {
            consumers.set(id, context.services!);
            if (id === "test.consumer") actor = context;
          },
        }),
    });
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((entry) => enabled.has(entry.manifest.id))
      .map((entry) => [entry.manifest.id, entry.state]),
  ).toEqual(
    expect.arrayContaining([
      [provider.id, "active"],
      ["test.consumer", "active"],
    ]),
  );
  const handles = consumers.get("test.consumer")!;
  const client = new ModelAccountsClient({
    catalog: handles.catalog!,
    operations: handles.operations!,
    login: handles.login!,
  });
  const currentClient = () => {
    const ports = consumers.get("test.consumer")!;
    return new ModelAccountsClient({
      catalog: ports.catalog!,
      operations: ports.operations!,
      login: ports.login!,
    });
  };
  const otherHandles = consumers.get("test.other")!;
  const other = new ModelAccountsClient({
    catalog: otherHandles.catalog!,
    operations: otherHandles.operations!,
    login: otherHandles.login!,
  });
  const events: VendorLoginEvent[] = [];
  const subscription = client.loginEvents();
  const reader = (async () => {
    for await (const event of subscription) events.push(event);
  })().catch(() => {});
  cleanups.push(async () => {
    await subscription.return?.();
    await reader;
  });
  const until = async (predicate: () => boolean) => {
    await vi.waitFor(() => expect(predicate()).toBe(true));
  };
  const start = async () => {
    const { loginId } = await client.start(vendorId);
    await until(() =>
      events.some(
        (event) => event.loginId === loginId && event.type === "prompt",
      ),
    );
    const prompt = events.find(
      (event) => event.loginId === loginId && event.type === "prompt",
    )!;
    if (prompt.type !== "prompt") throw new Error("Missing prompt");
    return { loginId, promptId: prompt.promptId };
  };
  const connect = async (token = "test-token") => {
    const login = await start();
    await client.respond(login.loginId, login.promptId, token);
    await until(() =>
      events.some(
        (event) =>
          event.loginId === login.loginId &&
          ["done", "error"].includes(event.type),
      ),
    );
    expect(
      events.find(
        (event) => event.loginId === login.loginId && event.type === "error",
      ),
    ).toBeUndefined();
    const done = events.find(
      (event) => event.loginId === login.loginId && event.type === "done",
    )!;
    if (done.type !== "done") throw new Error("Login failed");
    return done.accountId;
  };
  const input = (profileId: string) => ({
    profileId,
    model: model.id,
    reasoningEffort: "none",
    requestId: "opaque-request",
    messages: [{ id: "u", createdAt: "", role: "user", content: "Hello" }],
    tools: [],
  });
  return {
    runtime,
    enabled,
    root,
    opened,
    handles,
    client,
    other,
    events,
    until,
    start,
    connect,
    input,
    currentClient,
    actor,
    projectedProfiles: projectedProfiles!,
  };
}
const response = () =>
  new Response(
    'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":null}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":3},"completion_tokens_details":{"reasoning_tokens":2}}}\n\n' +
      "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
async function collect(stream: AsyncIterable<unknown>) {
  const events: ModelInferenceEvent[] = [];
  for await (const event of stream) events.push(event as ModelInferenceEvent);
  return events;
}

describe("model account owner", () => {
  it("converges actual catalog subscription and publication after startup and account changes", async () => {
    const actualPublish = ModelProviders.prototype.publish;
    const references = new Map<string, ReturnType<ModelProviders["publish"]>>();
    const stable = Promise.withResolvers<void>();
    let publications = 0;
    let observing = false;
    const publish = vi
      .spyOn(ModelProviders.prototype, "publish")
      .mockImplementation(function (
        this: ModelProviders,
        input,
        context,
        localIds,
      ) {
        if (++publications > 64) {
          const error = new Error(
            "Model publication feedback did not converge",
          );
          stable.reject(error);
          throw error;
        }
        const reference = actualPublish.call(this, input, context, localIds);
        const key = JSON.stringify([context.caller, input.id]);
        if (observing && references.get(key) === reference) stable.resolve();
        references.set(key, reference);
        return reference;
      });
    void stable.promise.catch(() => {});
    try {
      const f = await fixture();
      expect(publications).toBe(1);
      const revisions: unknown[] = [];
      const events = f.projectedProfiles.subscribe("changed");
      const reader = (async () => {
        for await (const event of events) revisions.push(event);
      })().catch(() => {});
      cleanups.push(async () => {
        await events.return?.();
        await reader;
      });
      await f.projectedProfiles.call("list", {});
      await f.client.list();
      observing = true;
      const accountId = await f.connect();
      await stable.promise;
      expect(await f.projectedProfiles.call("list", {})).toEqual([
        expect.objectContaining({
          id: accountId,
          connection: { kind: "account", accountId },
        }),
      ]);
      expect(revisions).toHaveLength(1);
      expect(publications).toBeLessThan(64);
    } finally {
      publish.mockRestore();
    }
  });

  it("publishes its empty headless projection without importing OAuth collections or requiring secure storage", async () => {
    const f = await fixture(false);
    expect(fake.create).not.toHaveBeenCalled();
    expect(await f.client.profiles()).toEqual([]);
    expect(await f.handles.profiles!.call("list", {})).toEqual([]);
    await f.client.list();
    expect(fake.create).toHaveBeenCalledTimes(1);
  });

  it("owns encrypted independent accounts and streams through the shared bridge and public model registry", async () => {
    const f = await fixture();
    const first = await f.connect("first-secret");
    const second = await f.connect("second-secret");
    const profiles = (await f.handles.profiles!.call(
      "list",
      {},
    )) as ModelProfile[];
    expect(profiles.map((profile) => profile.id)).toEqual([first, second]);
    expect(profiles[0]).toMatchObject({
      connection: { kind: "account", accountId: first },
      runtimeProvider: { owner: provider.id, id: "accounts" },
    });
    expect(
      await f.handles.selection!.call("resolve", {
        profileId: first,
        model: model.id,
        reasoningEffort: "none",
      }),
    ).toMatchObject({
      provider: {
        owner: provider.id,
        service: { id: `${provider.id}.inference` },
      },
    });
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("authorization")).toBe(
        "Bearer first-secret",
      );
      expect(JSON.parse(String(init.body)).max_tokens).toBe(1000);
      return response();
    });
    vi.stubGlobal("fetch", fetcher);
    const output = await collect(
      f.handles.inference!.stream("generate", f.input(first)),
    );
    expect(output).toEqual(
      expect.arrayContaining([
        { type: "text-delta", text: "hello" },
        expect.objectContaining({ type: "completed" }),
      ]),
    );
    expect(output.at(-1)).toMatchObject({
      type: "completed",
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 3,
        reasoningTokens: 2,
      },
    });
    const stored = await readFile(
      join(f.root, provider.id, "accounts.json"),
      "utf8",
    );
    expect(stored).not.toContain("first-secret");
    expect(stored).not.toContain("second-secret");
    expect(
      JSON.stringify([await f.client.list(), profiles, f.events]),
    ).not.toMatch(/first-secret|second-secret|encryptedCredential|"refresh"/);
    expect(f.opened).toEqual([
      "https://fixture.invalid/login",
      "https://fixture.invalid/login",
    ]);
    expect(await f.client.usage(first)).toMatchObject({
      state: "unsupported",
      windows: [],
    });
    await f.client.configure(
      first,
      "fixture-model",
      { alias: "Edited model", defaultReasoningEffort: "low" },
      { maxOutputTokens: 512 },
    );
    expect((await f.client.profiles())[0]).toMatchObject({
      modelConfigurations: {
        "fixture-model": {
          alias: "Edited model",
          defaultReasoningEffort: "low",
        },
      },
      modelBudgets: { "fixture-model": { maxOutputTokens: 512 } },
    });
    expect(
      (await f.client.profiles())[1]?.modelConfigurations?.["fixture-model"]
        ?.alias,
    ).toBeUndefined();
    await f.client.rename(first, "Renamed");
    expect((await f.client.profiles())[0]?.name).toBe("Renamed");
    await f.client.remove(first);
    expect(
      ((await f.handles.profiles!.call("list", {})) as ModelProfile[]).map(
        (profile) => profile.id,
      ),
    ).toEqual([second]);
  });

  it("routes Codex and Claude through the selected ChatGPT account and revokes its leases on disable", async () => {
    const f = await fixture(true, "openai-codex");
    const token = (account: string) =>
      `fixture.${Buffer.from(
        JSON.stringify({
          "https://api.openai.com/auth": {
            chatgpt_account_id: account,
            chatgpt_plan_type: account === "first-workspace" ? "plus" : "free",
          },
        }),
      ).toString("base64url")}.signature`;
    const first = await f.connect(token("first-workspace"));
    const second = await f.connect(token("second-workspace"));
    const acquire = (profileId: string, protocol: string) =>
      f.handles.workerTransport!.call("lease", {
        profileId,
        model: model.id,
        protocol,
      }) as Promise<ModelWorkerTransportLease>;
    const codex = await acquire(first, "openai-responses");
    const claude = await acquire(first, "anthropic-messages");
    const other = await acquire(second, "openai-responses");
    expect(codex.nativeTools).toEqual({
      webSearch: true,
      imageGeneration: true,
    });
    expect(other.nativeTools).toEqual({
      webSearch: true,
      imageGeneration: false,
    });
    expect(claude.nativeTools).toBeUndefined();
    const clientFetch = globalThis.fetch;
    const calls: { url: string; account: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, request: RequestInit) => {
        const url = String(input);
        const headers = new Headers(request.headers);
        const workspace = headers.get("chatgpt-account-id");
        calls.push({ url, account: workspace });
        const body = JSON.parse(String(request.body));
        expect(headers.get("authorization")).toBe(
          `Bearer ${token(workspace ?? "first-workspace")}`,
        );
        expect(headers.get("x-openai-actor-authorization")).toBeNull();
        if (url.endsWith("/alpha/search")) {
          expect(body.model).toBe(model.id);
          return Response.json({ output: "search result" });
        }
        if (
          url.endsWith("/images/generations") ||
          url.endsWith("/images/edits")
        ) {
          expect(body.model).toBe("gpt-image-2");
          return Response.json({ data: [] });
        }
        expect(body.model).toBe(model.id);
        if (!workspace) return response();
        expect(url).toBe("https://chatgpt.com/backend-api/codex/responses");
        expect(JSON.parse(String(request.body))).toMatchObject({
          store: false,
          stream: true,
        });
        return new Response("event: response.completed\ndata: {}\n\n", {
          headers: { "content-type": "text/event-stream" },
        });
      },
    );
    const send = (
      lease: ModelWorkerTransportLease,
      path: string,
      body: object,
    ) =>
      clientFetch(lease.baseUrl + path, {
        method: "POST",
        headers: {
          authorization: `Bearer ${lease.apiKey}`,
          "x-openai-actor-authorization": "local marker",
        },
        body: JSON.stringify(body),
      });
    expect(
      await (
        await send(codex, "/responses", {
          model: "wrong-model",
          input: "hello",
          stream: true,
          store: true,
        })
      ).text(),
    ).toContain("response.completed");
    expect(
      await (
        await send(claude, "/messages", {
          messages: [{ role: "user", content: "hello" }],
          max_tokens: 16,
        })
      ).json(),
    ).toMatchObject({
      content: [{ type: "text", text: "hello" }],
    });
    expect(calls.map(({ account }) => account)).toEqual([
      "first-workspace",
      null,
    ]);
    expect(codex.apiKey).not.toBe(token("first-workspace"));
    expect(other.apiKey).not.toBe(codex.apiKey);
    const invalid = await clientFetch(other.baseUrl + "/responses", {
      method: "POST",
      headers: { authorization: `Bearer ${codex.apiKey}` },
    });
    expect(invalid.status).toBe(401);
    expect(calls).toHaveLength(2);
    expect(
      (await send(codex, "/alpha/search", { model: "wrong-model" })).status,
    ).toBe(200);
    expect(
      (await send(codex, "/images/generations", { model: "gpt-image-2" }))
        .status,
    ).toBe(200);
    expect(
      (await send(codex, "/images/edits", { model: "gpt-image-2" })).status,
    ).toBe(200);
    expect((await send(other, "/images/generations", {})).status).toBe(404);
    expect((await send(claude, "/alpha/search", {})).status).toBe(404);
    expect(
      calls
        .slice(2)
        .map(({ url, account }) => [new URL(url).pathname, account]),
    ).toEqual([
      ["/backend-api/codex/alpha/search", "first-workspace"],
      ["/backend-api/codex/images/generations", "first-workspace"],
      ["/backend-api/codex/images/edits", "first-workspace"],
    ]);
    await f.client.configure(first, model.id, { supportsImages: false }, {});
    const textOnly = await acquire(first, "openai-responses");
    expect(textOnly.nativeTools).toEqual({
      webSearch: true,
      imageGeneration: false,
    });
    expect((await send(textOnly, "/images/generations", {})).status).toBe(404);
    await textOnly.release();
    await f.client.setEnabled(first, false);
    expect(codex.signal.aborted).toBe(true);
    expect(claude.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(false);
    await expect(acquire(first, "openai-responses")).rejects.toThrow();
    expect(
      await (
        await send(other, "/responses", { input: "hello", stream: true })
      ).text(),
    ).toContain("response.completed");
    expect(calls.at(-1)?.account).toBe("second-workspace");
  });

  it("keeps prompt status and events private to the calling plugin, and cancels pending prompts", async () => {
    const f = await fixture();
    const login = await f.start();
    expect(await f.client.status(login.loginId)).toMatchObject({
      state: "pending",
      prompts: [
        { type: "prompt", promptType: "secret", promptId: login.promptId },
      ],
    });
    await expect(f.other.status(login.loginId)).rejects.toThrow("unavailable");
    await expect(
      f.other.respond(login.loginId, login.promptId, "wrong-secret"),
    ).rejects.toThrow("unavailable");
    await f.client.cancel(login.loginId);
    await f.until(() =>
      f.events.some(
        (event) =>
          event.loginId === login.loginId && event.type === "cancelled",
      ),
    );
    expect(await f.client.status(login.loginId)).toMatchObject({
      state: "cancelled",
    });
    await expect(
      f.client.respond(login.loginId, login.promptId, "late-secret"),
    ).rejects.toThrow();
    expect((await f.client.list())[0]?.accounts).toEqual([]);
  });

  it("uses caller activation revocation rather than the completed start RPC to cancel sign-in", async () => {
    const f = await fixture();
    const login = await f.start();
    expect(await f.client.status(login.loginId)).toMatchObject({
      state: "pending",
    });
    f.enabled.delete("test.consumer");
    await f.runtime.reconcile(f.enabled);
    await f.until(
      () => false === f.events.some((event) => event.type === "done"),
    );
    await vi.waitFor(async () =>
      expect((await f.other.list())[0]?.accounts).toEqual([]),
    );
    await expect(f.client.status(login.loginId)).rejects.toThrow();
    f.enabled.add("test.consumer");
    await f.runtime.reconcile(f.enabled);
    await expect(f.currentClient().status(login.loginId)).rejects.toThrow(
      "unavailable",
    );
    await expect(f.client.list()).rejects.toThrow();
  });

  it("fails sign-in without a secure provider and never falls back to plaintext", async () => {
    const f = await fixture(false);
    const login = await f.start();
    await f.client.respond(login.loginId, login.promptId, "hidden-secret");
    await f.until(() =>
      f.events.some(
        (event) => event.loginId === login.loginId && event.type === "error",
      ),
    );
    expect(await f.client.status(login.loginId)).toMatchObject({
      state: "error",
      lastEvent: { message: "Account sign-in failed. Try again." },
    });
    expect(await f.client.profiles()).toEqual([]);
    expect(
      await readFile(join(f.root, provider.id, "accounts.json"), "utf8"),
    ).not.toContain("hidden-secret");
  });

  it("revokes an in-flight HTTP exchange on account disable and never revives the old stream", async () => {
    const f = await fixture();
    const account = await f.connect();
    const started = Promise.withResolvers<AbortSignal>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init: RequestInit) => {
        const signal = init.signal as AbortSignal;
        started.resolve(signal);
        return new Promise<Response>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      }),
    );
    const stream = f.handles.inference!.stream("generate", f.input(account));
    const pending = stream.next();
    const signal = await started.promise;
    await f.client.setEnabled(account, false);
    expect(signal.aborted).toBe(true);
    const result = await pending;
    expect(result.value).toMatchObject({ type: "error" });
    await f.client.setEnabled(account, true);
    expect((await stream.next()).done).toBe(true);
    expect(signal.aborted).toBe(true);
  });

  it("does not prefetch a retry before the caller grants the next pull, and return cancels it", async () => {
    const f = await fixture();
    const account = await f.connect();
    const fetcher = vi.fn(async () => new Response("busy", { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const stream = f.handles.inference!.stream("generate", {
      ...f.input(account),
      retryLimit: 1,
    });
    expect((await stream.next()).value).toMatchObject({
      type: "transport-retry",
      attempt: 1,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await stream.return?.();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("closes pending logins, rejects stale handles and withdraws the provider projection", async () => {
    const f = await fixture();
    await f.connect();
    await f.start();
    f.enabled.delete(provider.id);
    await f.runtime.reconcile(f.enabled);
    await expect(f.client.list()).rejects.toThrow();
    expect(await f.projectedProfiles.call("list", {})).toEqual([]);
    const stored = JSON.parse(
      await readFile(join(f.root, provider.id, "accounts.json"), "utf8"),
    );
    expect(stored).toHaveLength(1);
    expect(stored[0].encryptedCredential).toBeTruthy();
  });
});

it("serializes credential refreshes, enforces vendor scope and refuses a delayed write after close", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-account-credential-"));
  const store = new AccountStore(join(root, "accounts.json"), {
    encrypt: async (value) => Buffer.from(value).toString("base64"),
    decrypt: async (value) => Buffer.from(value, "base64").toString(),
  });
  const row = await store.create("fixture", "Fixture");
  await store.setCredential(row.id, {
    type: "oauth",
    access: "initial",
    refresh: "initial",
    expires: 1,
  });
  await store.update(row.id, {
    models: [{ ...model, reasoningEfforts: ["none"] }],
    selectedModelIds: [model.id],
  });
  let credentials: CredentialStore | undefined;
  const service = new AccountService(
    store,
    () => {},
    async () => {},
    (scope) => {
      credentials = scope;
      return factory(scope);
    },
  );
  cleanups.push(async () => {
    await service.close();
    const checked = relative(tmpdir(), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe cleanup");
    await rm(root, { recursive: true, force: true });
  });
  await service.adapter(row.id, model.id, "none");
  await expect(credentials!.read("other-vendor")).rejects.toThrow();
  await Promise.all(
    ["-one", "-two"].map((suffix) =>
      credentials!.modify("fixture", async (current) => {
        await Promise.resolve();
        if (current?.type !== "oauth") throw new Error("Missing credential");
        return { ...current, access: `${current.access}${suffix}` };
      }),
    ),
  );
  expect(await store.credential(row.id)).toMatchObject({
    access: "initial-one-two",
  });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const late = credentials!.modify("fixture", async (current) => {
    entered.resolve();
    await release.promise;
    return {
      ...current!,
      type: "oauth",
      access: "late-secret",
      refresh: "late-secret",
      expires: 2,
    };
  });
  const rejection = expect(late).rejects.toThrow();
  await entered.promise;
  const closing = service.close();
  release.resolve();
  await rejection;
  await closing;
  expect(await store.credential(row.id)).toMatchObject({
    access: "initial-one-two",
  });
});

it("rejects read-only and reduced-budget account inference before any paid HTTP request", async () => {
  const f = await fixture();
  const id = await f.connect();
  const fetcher = vi.fn(async () => response());
  vi.stubGlobal("fetch", fetcher);
  for (const policy of [
    { readOnly: true },
    { permissionBudget: ["yomni.model-accounts.read"] },
  ]) {
    const output = await f.actor.withCallPolicy!(policy, () =>
      collect(f.handles.inference!.stream("generate", f.input(id))),
    );
    expect(output).toEqual([expect.objectContaining({ type: "error" })]);
  }
  expect(fetcher).not.toHaveBeenCalled();
});
