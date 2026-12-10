import { expect, it } from "vitest";
import type {
  AgentHarnessOption,
  ModelProfile,
  ModelProtocol,
} from "@yomni/contracts/model-profiles";
import {
  pickerEngines,
  harnessEfforts,
  modelHarnesses,
  modelSupportsFastMode,
} from "@yomni/model-catalog";
import { publication, saveProfile } from "../src/schemas";

const harnesses: AgentHarnessOption[] = [
  { id: "a", name: "Yomni", provider: "a" },
  {
    id: "b",
    name: "Claude Code",
    provider: "b",
    protocol: "anthropic-messages",
  },
  { id: "c", name: "Codex", provider: "c", protocol: "openai-responses" },
  { id: "d", name: "Pi", provider: "d" },
];
const connection = (protocol: ModelProtocol): ModelProfile => ({
  id: "api",
  name: "Third-party",
  baseUrl: "https://api.example/v1",
  protocol,
  enabled: true,
  hasApiKey: true,
  updatedAt: "",
  models: ["one", "two"],
  defaultModel: "one",
  harnesses,
});

it.each([
  ["openai-chat", ["direct", "compatible", "compatible", "direct"]],
  ["openai-responses", ["direct", "compatible", "direct", "direct"]],
  ["anthropic-messages", ["direct", "direct", "compatible", "direct"]],
] as const)("projects four installed runtimes for %s", (protocol, modes) => {
  expect(
    modelHarnesses(connection(protocol), "one").map((item) => item.mode),
  ).toEqual(modes);
});

it("binds direct aliases and compatibility preferences to the individual model", () => {
  const profile: ModelProfile = {
    ...connection("openai-chat"),
    modelConfigurations: {
      one: {
        protocolEndpoints: {
          "openai-responses": {
            baseUrl: "https://api.example/v1",
            model: "actual-one",
          },
        },
        disabledCompatibilityHarnesses: ["b", "c"],
      },
    },
  };
  expect(
    modelHarnesses(profile, "one").map((item) => [item.id, item.mode]),
  ).toEqual([
    ["a", "direct"],
    ["c", "direct"],
    ["d", "direct"],
  ]);
  expect(modelHarnesses(profile, "two").map((item) => item.id)).toEqual([
    "a",
    "b",
    "c",
    "d",
  ]);
  expect(
    saveProfile
      .pick({ modelConfigurations: true })
      .parse({ modelConfigurations: profile.modelConfigurations })
      .modelConfigurations,
  ).toEqual(profile.modelConfigurations);
});

it("accepts the full set of provider protocols and explicit native worker capabilities", () => {
  const value = {
    protocols: ["openai-chat", "anthropic-messages", "openai-responses"],
    workerProtocols: ["anthropic-messages", "openai-responses"],
  };
  expect(
    publication.pick({ protocols: true, workerProtocols: true }).parse(value),
  ).toEqual(value);
});

it("offers subscription engines only for routes published for that model", () => {
  const profile: ModelProfile = {
    ...connection("openai-chat"),
    connection: { kind: "account", accountId: "signed-in-account" },
    workerRoutes: {
      one: { "openai-responses": "direct", "anthropic-messages": "compatible" },
    },
  };
  expect(
    modelHarnesses(profile, "one").map(({ name, mode }) => [name, mode]),
  ).toEqual([
    ["Yomni", "direct"],
    ["Claude Code", "compatible"],
    ["Codex", "direct"],
    ["Pi", "direct"],
  ]);
  expect(modelHarnesses(profile, "two").map(({ name }) => name)).toEqual([
    "Yomni",
    "Pi",
  ]);
});

it("exposes subscription Fast only on a direct route confirmed for that model", () => {
  const api = connection("openai-chat");
  const profile: ModelProfile = {
    ...api,
    connection: { kind: "account", accountId: "signed-in-account" },
    harnesses: harnesses.map((harness) =>
      harness.id === "c" ? { ...harness, directFastModels: ["one"] } : harness,
    ),
    workerRoutes: {
      one: { "openai-responses": "direct", "anthropic-messages": "compatible" },
      two: { "openai-responses": "direct" },
    },
  };
  expect(modelSupportsFastMode(profile, "one", "c")).toBe(true);
  expect(modelSupportsFastMode(profile, "one", "a")).toBe(false);
  expect(modelSupportsFastMode(profile, "one", "b")).toBe(false);
  expect(modelSupportsFastMode(profile, "two", "c")).toBe(false);
  expect(modelSupportsFastMode(api, "one", "c")).toBe(false);
});

it("uses the native effort intersection only on direct routes", () => {
  const profile: ModelProfile = {
    ...connection("anthropic-messages"),
    modelConfigurations: { one: { reasoningEfforts: ["minimal", "high"] } },
    harnesses: [{ ...harnesses[1]!, directReasoningEfforts: ["high"] }],
  };
  expect(harnessEfforts(profile, "one", "b")).toEqual(["high"]);
  expect(
    harnessEfforts({ ...profile, protocol: "openai-chat" }, "one", "b"),
  ).toEqual(["minimal", "high"]);
  expect(
    modelHarnesses(
      {
        ...profile,
        modelConfigurations: { one: { reasoningEfforts: ["minimal"] } },
      },
      "one",
    ),
  ).toEqual([]);
});

it("uses each model's native options on direct subscription routes", () => {
  const api: ModelProfile = {
    ...connection("openai-responses"),
    modelConfigurations: {
      one: { reasoningEfforts: ["low", "high"] },
      two: { reasoningEfforts: ["low", "high"] },
    },
    harnesses: [{
      ...harnesses[2]!,
      directReasoningEfforts: ["low", "high"],
      subscriptionModelReasoningEfforts: {
        one: ["low", "high", "max", "ultra"],
        two: ["low", "high", "max"],
      },
    }],
  };
  const account: ModelProfile = {
    ...api,
    connection: { kind: "account", accountId: "signed-in-account" },
    workerRoutes: {
      one: { "openai-responses": "direct" },
      two: { "openai-responses": "direct" },
    },
  };
  expect(harnessEfforts(account, "one", "c")).toEqual(["low", "high", "max", "ultra"]);
  expect(harnessEfforts(account, "two", "c")).toEqual(["low", "high", "max"]);
  expect(harnessEfforts(api, "one", "c")).toEqual(["low", "high"]);
  expect(harnessEfforts({
    ...account,
    workerRoutes: { one: { "openai-responses": "compatible" } },
  }, "one", "c")).toEqual(["low", "high"]);
});

it("keeps same-model switches on the owning native connection, including the return trip", () => {
  const base = connection("openai-chat");
  const native: ModelProfile = { ...base, id: "work-cli", harnesses: [],
    connection: { kind: "agent", adapterId: "cli", instanceId: "work-cli", adapterName: "CLI" } };
  const account: ModelProfile = { ...base, id: "work-account", nativeProfileId: native.id,
    connection: { kind: "account", accountId: "work" }, harnesses: [harnesses[0]!] };
  const other = { ...account, id: "personal-account", nativeProfileId: "personal-cli" };
  const profiles = [other, account, native];
  const initial = { profileId: native.id, model: "one", cliReasoning: "vendor-level", reasoningEffort: "none" as const };
  const engines = pickerEngines(profiles, initial);
  expect(engines.choices.map(item => item.label)).toEqual(["CLI", "Yomni"]);
  const routed = engines.select(harnesses[0]!.id)!;
  expect(routed.profileId).toBe(account.id);
  expect(routed.cliReasoning).toBeUndefined();
  expect(pickerEngines(profiles, routed).select("")).toMatchObject({ profileId: native.id, harness: undefined });
  expect(pickerEngines([other, native], initial).choices).toHaveLength(1);
  expect(pickerEngines([{ ...account, models: [] }, native], initial).choices).toHaveLength(1);
});
