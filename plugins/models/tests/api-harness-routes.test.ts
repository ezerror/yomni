import { expect, it } from "vitest";
import type {
  AgentHarnessOption,
  ModelProfile,
  ModelProtocol,
} from "@yomni/contracts/model-profiles";
import { harnessEfforts, modelHarnesses } from "@yomni/model-catalog";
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
