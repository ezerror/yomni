import { describe, expect, it, vi } from "vitest";
import type {
  ModelAdapter,
  ModelProfile,
  ModelRequest,
  StartRunInput,
} from "@modera/contracts";
import { ModelRuntimeFactory } from "../apps/desktop/src/main/model/model-runtime-factory";

const input = {
  sessionId: "session",
  projectId: "project",
  content: "question",
  selection: { profileId: "profile", model: "model", reasoningEffort: "low" },
} as StartRunInput;
const profile = {
  id: "profile",
  name: "Model",
  enabled: true,
  protocol: "openai-chat",
  baseUrl: "https://example.invalid",
  defaultModel: "model",
  models: ["model"],
  hasApiKey: true,
  apiKey: "secret",
  updatedAt: new Date(0).toISOString(),
} satisfies ModelProfile & { apiKey: string };
const request = {
  messages: [],
  signal: new AbortController().signal,
} as unknown as ModelRequest;

describe("ModelRuntimeFactory", () => {
  it("delegates ordinary API profiles to the configured transport factory", async () => {
    const adapter: ModelAdapter = {
      async *stream() {
        yield { type: "completed" };
      },
    };
    const createApi = vi.fn(() => adapter);
    const factory = new ModelRuntimeFactory(() => undefined, createApi);
    expect(factory.create(profile, input)).toBe(adapter);
    expect(createApi).toHaveBeenCalledWith(profile, input);
  });

  it("resolves an account transport lazily at stream time", async () => {
    const adapter: ModelAdapter = {
      async *stream() {
        yield { type: "text-delta", text: "ok" };
      },
    };
    const accounts = { adapter: vi.fn(async () => adapter) };
    const createApi = vi.fn(() => adapter);
    const factory = new ModelRuntimeFactory(() => accounts, createApi);
    const account = {
      ...profile,
      connection: { kind: "account" as const, accountId: "account-1" },
    };
    const selected = factory.create(account, input);
    expect(accounts.adapter).not.toHaveBeenCalled();
    const events = [];
    for await (const event of selected.stream(request)) events.push(event);
    expect(events).toEqual([{ type: "text-delta", text: "ok" }]);
    expect(accounts.adapter).toHaveBeenCalledWith("account-1", "model", "low");
    expect(createApi).not.toHaveBeenCalled();
  });

  it("does not silently fall back to an API when an account service is missing", () => {
    const createApi = vi.fn();
    const factory = new ModelRuntimeFactory(() => undefined, createApi);
    expect(() =>
      factory.create(
        { ...profile, connection: { kind: "account", accountId: "missing" } },
        input,
      ),
    ).toThrow("厂商账户服务不可用");
    expect(createApi).not.toHaveBeenCalled();
  });

  it("classifies an unavailable account service without selecting an API fallback", () => {
    const createApi = vi.fn();
    const factory = new ModelRuntimeFactory(() => undefined, createApi);
    expect(() =>
      factory.create(
        { ...profile, connection: { kind: "account", accountId: "missing" } },
        input,
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "CONNECTION_FAILED",
        source: "model-runtime",
        retryable: false,
      }),
    );
    expect(createApi).not.toHaveBeenCalled();
  });

  it("rejects an external Agent profile instead of routing it through the API factory", () => {
    const createApi = vi.fn();
    const factory = new ModelRuntimeFactory(() => undefined, createApi);
    expect(() =>
      factory.create(
        {
          ...profile,
          connection: {
            kind: "agent",
            adapterId: "codex",
            instanceId: "local",
          },
        },
        input,
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "INVALID_STATE",
        source: "model-runtime",
        retryable: false,
      }),
    );
    expect(createApi).not.toHaveBeenCalled();
  });

  it("fails closed for an unrecognized persisted connection kind", () => {
    const createApi = vi.fn();
    const factory = new ModelRuntimeFactory(() => undefined, createApi);
    expect(() =>
      factory.create(
        {
          ...profile,
          connection: { kind: "future" },
        } as unknown as typeof profile,
        input,
      ),
    ).toThrowError(
      expect.objectContaining({
        code: "INVALID_STATE",
        source: "model-runtime",
      }),
    );
    expect(createApi).not.toHaveBeenCalled();
  });

  it("does not start an account stream after cancellation during adapter acquisition", async () => {
    let release!: (adapter: ModelAdapter) => void;
    const adapterReady = new Promise<ModelAdapter>((resolve) => {
      release = resolve;
    });
    const stream = vi.fn(async function* () {
      yield { type: "completed" as const };
    });
    const accounts = { adapter: vi.fn(() => adapterReady) };
    const controller = new AbortController();
    const factory = new ModelRuntimeFactory(() => accounts, vi.fn());
    const selected = factory.create(
      {
        ...profile,
        connection: { kind: "account", accountId: "account-1" },
      },
      input,
    );
    const reading = selected
      .stream({ ...request, signal: controller.signal })
      [Symbol.asyncIterator]()
      .next();
    await vi.waitFor(() => expect(accounts.adapter).toHaveBeenCalledOnce());
    controller.abort();
    release({ stream });
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(stream).not.toHaveBeenCalled();
  });
});
