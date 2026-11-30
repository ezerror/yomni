import { afterEach, expect, it, vi } from "vitest";
import type {
  ModelProfile,
  ResolvedModelSelection,
} from "@yomni/contracts/model-profiles";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import { MODEL_INFERENCE_CONTRACT } from "@yomni/contracts/model-inference";
import {
  modelLifecycleForEndpoint,
  withModelLifecycle,
} from "@yomni/model-catalog";
import { inference } from "../src/inference";
import {
  anthropicDone,
  anthropicStart,
  anthropicStream,
} from "./fixtures/model-streams";

const official = "https://api.anthropic.com/v1";
const confirmed = "claude-sonnet-4-20250514";
const announced = "claude-sonnet-4-5";
const replacement = "claude-sonnet-5-5";
const profile: ModelProfile = {
  id: "fixture",
  name: "Anthropic",
  protocol: "anthropic-messages",
  baseUrl: official,
  models: [confirmed, announced, replacement],
  defaultModel: confirmed,
  enabled: true,
  hasApiKey: true,
  updatedAt: "fixture",
};

afterEach(() => vi.unstubAllGlobals());

it("projects official lifecycle facts without changing the stored selection or marking another endpoint", () => {
  const status = (baseUrl: string, model: string, day: string) =>
    modelLifecycleForEndpoint(
      "anthropic-messages",
      baseUrl,
      model,
      new Date(`${day}T12:00:00Z`),
    )?.state;
  expect(status(official, announced, "2026-11-29")).toBe("deprecated");
  expect(status(`${official}/messages`, announced, "2026-11-30")).toBe(
    "retirement-due",
  );
  expect(status(official, announced, "2026-12-02")).toBe("retirement-due");
  expect(status(official, confirmed, "2026-11-30")).toBe("retired");
  expect(
    status("https://api.anthropic.com.example.com/v1", confirmed, "2026-11-30"),
  ).toBeUndefined();
  expect(
    status("https://api.anthropic.com/proxy/v1", confirmed, "2026-11-30"),
  ).toBeUndefined();
  expect(
    status("https://api.anthropic.com:8443/v1", confirmed, "2026-11-30"),
  ).toBeUndefined();
  expect(status(official, "account-unavailable", "2026-11-30")).toBeUndefined();
  expect(withModelLifecycle(profile)).toMatchObject({
    defaultModel: confirmed,
    models: profile.models,
  });
  expect(
    withModelLifecycle({
      ...profile,
      connection: { kind: "account", accountId: "fixture" },
    }).modelLifecycle,
  ).toBeUndefined();
  expect(
    modelLifecycleForEndpoint(
      "openai-responses",
      "https://api.openai.com/v1",
      "gpt-5-mini",
      new Date("2026-12-01"),
    ),
  ).toMatchObject({
    state: "deprecated",
    retirementDate: "2026-12-11",
    replacementModel: "gpt-6.1-terra",
  });
});

it("prevents a confirmed retirement only on its official API and sends the explicit replacement once", async () => {
  const fakeEndpoint = "https://third-party.fixture/v1";
  const fetch = vi.fn(async (address: string | URL) => {
    const url = new URL(address);
    if (url.hostname === "missing.fixture")
      return new Response("unknown endpoint", { status: 404 });
    return new Response(anthropicStream([anthropicStart, ...anthropicDone]));
  });
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  const grant = {
    signal,
    available: () => true,
    grantedPermissions: ["yomni.models.generate"],
  };
  const context = {
    signal,
    callerAuthority: grant,
  } as unknown as ServiceCallContext;
  const call = async (baseUrl: string, model: string) => {
    const current = { ...profile, baseUrl };
    const selection = {
      profileId: current.id,
      model,
      reasoningEffort: "none" as const,
    };
    const selected: ResolvedModelSelection = {
      profile: current,
      selection,
      provider: {
        owner: "yomni.model-api",
        id: "api",
        kind: "api",
        service: {
          ...MODEL_INFERENCE_CONTRACT,
          id: "yomni.model-api.inference",
        },
      },
    };
    const host = {
      pluginId: "yomni.model-api",
      signal,
      services: {
        selection: { call: async () => selected },
        credentials: {
          call: async () => ({ profile: current, apiKey: "fixture-key" }),
        },
      },
    } as unknown as PluginContext;
    const events = [];
    for await (const event of inference(
      host,
      { ...selection, messages: [], tools: [] },
      context,
    ))
      events.push(event);
    return events;
  };
  expect(await call(official, confirmed)).toEqual([
    {
      type: "error",
      error: { kind: "invalid", message: "MODEL_CONNECTION_RETIRED" },
    },
  ]);
  expect(fetch).not.toHaveBeenCalled();
  expect(await call(fakeEndpoint, confirmed)).not.toContainEqual(
    expect.objectContaining({ type: "error" }),
  );
  expect(await call(official, replacement)).not.toContainEqual(
    expect.objectContaining({ type: "error" }),
  );
  const unavailable = await call("https://missing.fixture/v1", confirmed);
  expect(unavailable.at(-1)).toMatchObject({
    type: "error",
    error: { kind: "request" },
  });
  expect(JSON.stringify(unavailable)).not.toContain("MODEL_CONNECTION_RETIRED");
  expect(fetch.mock.calls.map(([address]) => new URL(address).host)).toEqual([
    "third-party.fixture",
    "api.anthropic.com",
    "missing.fixture",
  ]);
});
