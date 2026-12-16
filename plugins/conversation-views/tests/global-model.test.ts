import {
  profile as catalogProfile,
  document,
} from "../../../tools/test-fixtures/catalog-reasoning";
import { withCatalogModels, parseModelCatalog, pickerModelIds } from "@yomni/model-catalog";
import { expect, it } from "vitest";
import type { ModelProfile, ModelSelection } from "@yomni/contracts";
import { reconcileModel } from "../ui/app/useGlobalModel";
import { modelAvailable } from "../ui/features/chat/model-availability";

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

it("initializes a native model once, retaining valid manual choices across refreshes", () => {
  const profile = {
    ...catalogProfile,
    connection: { kind: "agent", instanceId: "native", adapterId: "test" },
    models: ["first"],
    defaultModel: "first",
    modelConfigurations: {
      first: {
        cliReasoningOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
        ],
      },
    },
  } as ModelProfile;
  const initial = reconcileModel(
    { profileId: "", model: "", reasoningEffort: "none" },
    [profile],
  );
  expect(initial.cliReasoning).toBe("high");
  const edited = { ...initial, cliReasoning: "low" };
  expect(reconcileModel(edited, [profile])).toBe(edited);
  const unknown = {
    ...profile,
    modelConfigurations: {
      first: {
        cliReasoningOptions: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      },
    },
  };
  expect(reconcileModel(edited, [unknown]).cliReasoning).toBeUndefined();
});

it("reconciles missing or unsupported global reasoning choices to the catalog default", () => {
  const profile = withCatalogModels(
    catalogProfile,
    parseModelCatalog(document),
  );
  expect(
    reconcileModel(
      { profileId: profile.id, model: "pro", reasoningEffort: "medium" },
      [profile],
    ).reasoningEffort,
  ).toBe("high");
  expect(
    reconcileModel({ profileId: "", model: "", reasoningEffort: "none" }, [
      profile,
    ]).reasoningEffort,
  ).toBe("high");
});

it("reopens a grouped CLI model with its saved level even when the first model and default differ", () => {
  const profile: ModelProfile = {
    ...catalogProfile,
    connection: { kind: "agent", instanceId: "native", adapterId: "test" },
    models: ["gpt-oss-120b-medium", "gemini-4-neon"],
    defaultModel: "gpt-oss-120b-medium",
    modelConfigurations: {
      "gemini-4-neon": {
        cliReasoningOptions: ["low", "medium", "high"].map((id) => ({
          id, label: id, isDefault: id === "medium", variantModelId: "gemini-4-neon-" + id,
        })),
      },
    },
  };
  const saved = Object.freeze({ profileId: profile.id, model: "gemini-4-neon-high", reasoningEffort: "none" as const });
  const selected = reconcileModel(saved, [profile]);
  expect(selected).toMatchObject({ model: "gemini-4-neon", cliReasoning: "high" });
  expect(modelAvailable([profile], selected)).toBe(true);
  expect(reconcileModel({ ...saved, cliReasoning: "low" }, [profile])).toMatchObject({
    model: "gemini-4-neon", cliReasoning: "low",
  });
  expect(reconcileModel({ ...saved, model: "gpt-oss-120b-medium" }, [profile]).model).toBe("gpt-oss-120b-medium");
  const unknown = { ...saved, model: "gemini-9-ultra-high" };
  expect(reconcileModel(unknown, [profile])).toBe(unknown);
  expect(modelAvailable([profile], unknown)).toBe(false);
  expect(pickerModelIds(profile, selected)).toEqual(profile.models);
  expect(pickerModelIds(profile, unknown)).toEqual([...profile.models, unknown.model]);
  expect(pickerModelIds(profile, { ...unknown, profileId: "other" })).toEqual(profile.models);
  for (const unavailable of [
    { ...profile, enabled: false },
    { ...profile, models: [profile.defaultModel] },
    { ...profile, availableModels: [...profile.models, saved.model] },
    { ...profile, modelConfigurations: {
      ...profile.modelConfigurations,
      [profile.defaultModel]: profile.modelConfigurations!["gemini-4-neon"]!,
    } },
  ]) expect(reconcileModel(saved, [unavailable])).toBe(saved);
  expect(saved.model).toBe("gemini-4-neon-high");
});
