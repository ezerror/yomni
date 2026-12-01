import type { ModelProfile, ModelSelection } from "@yomni/contracts";
import { expect, it } from "vitest";
import {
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
