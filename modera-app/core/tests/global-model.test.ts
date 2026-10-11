import { expect, it } from "vitest";
import type { ModelProfile, ModelSelection } from "@modera/contracts";
import { reconcileModel } from "../apps/desktop/src/renderer/src/app/useGlobalModel";
import { modelAvailable } from "../apps/desktop/src/renderer/src/features/chat/model-availability";

it("retains the global choice during loading and reconciles removed models", () => {
  const selection: ModelSelection = {
    profileId: "p",
    model: "second",
    reasoningEffort: "high",
  };
  const profile = {
    enabled: true,
    name: "Profile",
    protocol: "openai-chat",
    baseUrl: "https://example.test",
    hasApiKey: false,
    updatedAt: "",
    id: "p",
    models: ["first", "second"],
    defaultModel: "first",
  } as ModelProfile;
  expect(reconcileModel(selection, [])).toBe(selection);
  expect(reconcileModel(selection, [profile])).toBe(selection);
  expect(modelAvailable([profile], selection)).toBe(true);
  expect(modelAvailable([], selection)).toBe(false);
  expect(modelAvailable([{ ...profile, enabled: false }], selection)).toBe(
    false,
  );
  expect(modelAvailable([{ ...profile, models: ["first"] }], selection)).toBe(
    false,
  );
  expect(
    reconcileModel(selection, [{ ...profile, models: ["first"] }]),
  ).toEqual({ ...selection, model: "first" });
  expect(
    reconcileModel(selection, [{ ...profile, id: "replacement" }]),
  ).toEqual({ ...selection, profileId: "replacement", model: "first" });
});
