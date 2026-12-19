import type { ModelProfile } from "@yomni/contracts";
import type { AgentConnection, AgentLaunchCatalog } from "@yomni/contracts/model-cli";
import { expect, it } from "vitest";
import { needsLaunchDiscovery, projectLaunchAvailability } from "../ui/agent-launch-availability";

const piHarness = "yomni.pi-agent.runtime";
const profile: ModelProfile = {
  id: "model-profile",
  name: "Model connection",
  enabled: true,
  protocol: "openai-chat",
  baseUrl: "http://127.0.0.1:1/v1",
  hasApiKey: false,
  updatedAt: "",
  defaultModel: "model",
  models: ["model"],
  harnesses: [{ id: piHarness, name: "Pi", provider: "yomni.pi-agent" }],
};
const catalog: AgentLaunchCatalog = {
  preferences: {
    defaultSurface: "terminal",
    defaultAgentId: "pi",
    approvalMode: "own",
    overrides: {},
    customAgents: [],
  },
  effectiveDefaultAgentId: null,
  agents: [
    {
      id: "pi",
      name: "Pi",
      executable: "pi",
      defaultExecutable: "pi",
      args: [],
      installed: false,
      enabled: true,
      surfaces: ["terminal"],
      surface: "terminal",
      approvalModes: ["own"],
      approvalModesBySurface: { chat: ["own"], terminal: ["own"] },
      approvalMode: "own",
      chatReady: false,
      chatHarnessId: piHarness,
      terminalReady: false,
    },
  ],
};

it("falls back to Pi Chat when the models can use Pi but the CLI is missing", () => {
  const next = projectLaunchAvailability(catalog, [profile]);
  expect(next.agents[0]).toMatchObject({
    surfaces: ["chat", "terminal"],
    surface: "chat",
    chatReady: true,
    installed: false,
    terminalReady: false,
  });
  expect(next.effectiveDefaultAgentId).toBe("pi");
  expect(
    projectLaunchAvailability(catalog, [{ ...profile, enabled: false }]),
  ).toEqual(catalog);
});

it("retains a Pi surface override when both Chat and the native Terminal are ready", () => {
  const withCli: AgentLaunchCatalog = {
    ...catalog,
    agents: [{ ...catalog.agents[0]!, terminalReady: true, installed: true }],
  };
  expect(projectLaunchAvailability(withCli, [profile]).agents[0]?.surface).toBe(
    "terminal",
  );
  const withOverride = {
    ...withCli,
    preferences: {
      ...withCli.preferences,
      overrides: { pi: { surface: "chat" as const } },
    },
  };
  expect(
    projectLaunchAvailability(withOverride, [profile]).agents[0]?.surface,
  ).toBe("chat");
});

it("enables a bundled terminal when a profile can use its runtime", () => {
  const managed = {
    ...catalog,
    agents: [
      {
        ...catalog.agents[0]!,
        terminalReady: true,
        terminalDefaultReady: false,
        terminalHarnessId: piHarness,
      },
    ],
  };
  expect(projectLaunchAvailability(managed, [profile]).agents[0]).toMatchObject({
    surface: "terminal",
    chatReady: true,
    terminalReady: true,
  });
  expect(projectLaunchAvailability(managed, []).agents[0]?.terminalReady).toBe(
    false,
  );
});

it("discovers new local engines without inspecting known connections on each visit", () => {
  const agent = { ...catalog.agents[0]!, installed: true, adapterId: "native" };
  const installed = { ...catalog, agents: [agent] };
  const row: AgentConnection = {
    id: "linked", name: "linked", adapterId: "native",
    authentication: "cli", executable: agent.executable,
    models: ["one"], enabled: true, updatedAt: "",
  };
  expect(needsLaunchDiscovery(installed, [])).toBe(true);
  expect(needsLaunchDiscovery(installed, [row])).toBe(false);
  expect(needsLaunchDiscovery(installed, [{ ...row, models: [] }])).toBe(true);
  expect(needsLaunchDiscovery(installed, [{ ...row, executable: "other" }])).toBe(true);
  expect(needsLaunchDiscovery(installed, [{ ...row, authentication: "isolated-cli" }])).toBe(true);
  expect(needsLaunchDiscovery(installed, [{ ...row, executable: "/bin/native", launchManaged: true }])).toBe(false);
  for (const change of [{ installed: false }, { enabled: false }, { custom: true }]) {
    expect(needsLaunchDiscovery({ ...installed, agents: [{ ...agent, ...change }] }, [])).toBe(false);
  }
});
