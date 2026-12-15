import type { ModelProfile, ModelSelection } from "@yomni/contracts";
import { expect, it } from "vitest";
import {
  conversationTerminalHandoff,
  piChatHarness,
  tabChatOptions,
  tabLaunchRuntimes,
  tabStandaloneChatOptions,
  tabTerminalSelection,
  yomniChatHarness,
} from "../ui/features/chat/tab-launch-runtimes";

const profile: ModelProfile = {
  id: "api",
  enabled: true,
  name: "Model connection",
  protocol: "openai-chat",
  baseUrl: "http://127.0.0.1:1/v1",
  hasApiKey: false,
  updatedAt: "",
  models: ["model"],
  defaultModel: "model",
  harnesses: [
    { id: yomniChatHarness, name: "Yomni", provider: "yomni.default-agent" },
    { id: piChatHarness, name: "Pi", provider: "yomni.pi-agent" },
  ],
};
const preferred: ModelSelection = {
  profileId: profile.id,
  model: "model",
  reasoningEffort: "default",
  harness: piChatHarness,
};

it("offers the Yomni runtime independently of the preferred runtime and CLI catalog", () => {
  const { initialModel, chatProfiles } = tabStandaloneChatOptions(
    yomniChatHarness,
    tabLaunchRuntimes([profile]),
    preferred,
  );
  expect(initialModel).toMatchObject({ harness: yomniChatHarness });
  expect(chatProfiles[0]?.harnesses?.map(({ id }) => id)).toEqual([
    yomniChatHarness,
  ]);
});

it("offers Pi Direct chat for the Pi preset without a native CLI connection", () => {
  const terminalPreset = {
    id: "pi",
    chatReady: false,
    chatHarnessId: piChatHarness,
  };
  const runtimes = tabLaunchRuntimes([profile]);
  expect(
    tabChatOptions(terminalPreset, runtimes, preferred).initialModel,
  ).toMatchObject({ profileId: profile.id, harness: piChatHarness });
  expect(
    tabChatOptions(terminalPreset, [], preferred).initialModel,
  ).toBeUndefined();
});

it("uses the native default before opening a new tab's model picker", () => {
  const native: ModelProfile = {
    ...profile,
    id: "native",
    connection: { kind: "agent", adapterId: "test", instanceId: "native" },
    modelConfigurations: {
      model: {
        cliReasoningOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
        ],
      },
    },
  };
  const agent = { id: "test", adapterId: "test", chatReady: true };
  const runtimes = tabLaunchRuntimes([native]);
  expect(tabChatOptions(agent, runtimes, preferred).initialModel).toMatchObject({
    profileId: "native",
    cliReasoning: "high",
  });
});

it("only forwards a selected model on the terminal's own route", () => {
  const pi = { terminalHarnessId: piChatHarness };
  expect(tabTerminalSelection(pi, [profile], preferred)).toEqual(preferred);
  expect(
    tabTerminalSelection(pi, [profile], {
      ...preferred,
      harness: yomniChatHarness,
    }),
  ).toBeUndefined();
  expect(tabTerminalSelection(pi, [], preferred)).toBeUndefined();
});

it("switches restored Codex history with its saved connection even when the composer uses another model", () => {
  const codex = { id: "codex", enabled: true, terminalHandoff: true, terminalModelAdapterId: "codex" };
  const native: ModelProfile = {
    ...profile, id: "native", models: ["gpt-6.2-sol"], defaultModel: "gpt-6.2-sol",
    connection: { kind: "agent", adapterId: "codex", adapterName: "Codex", instanceId: "native" },
  };
  const saved: ModelSelection = { profileId: native.id, model: native.defaultModel, reasoningEffort: "default" };
  const composer: ModelSelection = { profileId: profile.id, model: "model", reasoningEffort: "default" };
  expect(conversationTerminalHandoff([codex], [profile, native], saved, composer)).toEqual({ agent: codex, selection: saved });
  expect(conversationTerminalHandoff([codex], [profile], saved, composer)).toBeUndefined();
  expect(conversationTerminalHandoff([codex], [profile, native], undefined, saved)).toEqual({ agent: codex, selection: saved });
});
