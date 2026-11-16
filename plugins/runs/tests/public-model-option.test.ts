import { expect, it } from "vitest";
import {
  HOST_CAPABILITIES,
  hostCompatibilityIssues,
  type ModelProfile,
  type PluginManifest,
} from "@yomni/contracts";
import { publicModelOption } from "../src/public-model-option";
import { reasoningOptionProfile } from "../../../tools/test-fixtures/reasoning-option-profile";

it("uses catalog reasoning choices and valid user defaults for public model pickers", () => {
  const option = publicModelOption(
    reasoningOptionProfile,
    reasoningOptionProfile.models,
  );
  expect(option).toEqual({
    profileId: "api",
    name: "API model options",
    models: ["plain", "automatic", "power", "custom"],
    efforts: {
      plain: ["none"],
      automatic: ["default"],
      power: ["low", "high", "max"],
      custom: ["none", "minimal", "xhigh"],
    },
    defaultEfforts: {
      plain: "none",
      automatic: "default",
      power: "high",
      custom: "xhigh",
    },
  });
  expect(JSON.stringify(option)).not.toContain("secret");
  expect(option).not.toHaveProperty("baseUrl");
  expect(option).not.toHaveProperty("headers");
  option.efforts.custom!.reverse();
  expect(
    reasoningOptionProfile.modelConfigurations!.custom!.reasoningEfforts,
  ).toEqual(["none", "minimal", "xhigh"]);
});

it("advertises delegation option revision 2 while retaining compatibility for revision 1 consumers", () => {
  const manifest: PluginManifest = {
    apiVersion: 1,
    id: "example.model-picker",
    name: "Picker",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
    requiresHost: { "yomni.context.delegation.options": 2 },
  };
  expect(hostCompatibilityIssues(manifest)).toEqual([]);
  expect(
    hostCompatibilityIssues(manifest, {
      ...HOST_CAPABILITIES,
      "yomni.context.delegation.options": 1,
    }),
  ).toEqual(["Unsupported host capability: yomni.context.delegation.options@2"]);
  expect(
    hostCompatibilityIssues({
      ...manifest,
      requiresHost: { "yomni.context.delegation.options": 1 },
    }),
  ).toEqual([]);
});

it("preserves opaque native CLI choices, including default and empty metadata, for unrelated adapters", () => {
  const native = {
    id: "vendor:depth/custom",
    label: "Custom depth",
    token: "secret-token",
  };
  for (const adapterId of ["example.cli", "other.protocol"]) {
    const profile: ModelProfile = {
      ...reasoningOptionProfile,
      connection: { kind: "agent", adapterId, instanceId: "connection" },
      defaultModel: "native",
      models: ["native", "empty", "missing"],
      modelConfigurations: {
        native: {
          reasoningEfforts: [],
          cliReasoningOptions: [
            native,
            { id: "default", label: "Native default" },
            { id: "max", label: "Maximum" },
          ],
        },
        empty: { reasoningEfforts: [], cliReasoningOptions: [] },
      },
    };
    const option = publicModelOption(profile, profile.models);
    expect(option.cliReasoningOptions).toEqual({
      native: [
        { id: "vendor:depth/custom", label: "Custom depth" },
        { id: "default", label: "Native default" },
        { id: "max", label: "Maximum" },
      ],
      empty: [],
      missing: [],
    });
    expect(option.efforts.native).toEqual([]);
    expect(option.defaultEfforts.native).toBe("none");
    expect(JSON.stringify(option)).not.toContain("secret");
    option.cliReasoningOptions!.native![0]!.label = "Changed by consumer";
    expect(native.label).toBe("Custom depth");
  }
  const api = publicModelOption(
    {
      ...reasoningOptionProfile,
      modelConfigurations: { plain: { cliReasoningOptions: [native] } },
    },
    ["plain"],
  );
  expect(api).not.toHaveProperty("cliReasoningOptions");
});

it("advertises native scheduling model option metadata without changing delegation option revision", () => {
  const manifest: PluginManifest = {
    apiVersion: 1,
    id: "example.native-picker",
    name: "Native picker",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
    requiresHost: { "yomni.context.scheduling.model-options": 1 },
  };
  expect(hostCompatibilityIssues(manifest)).toEqual([]);
  const {
    "yomni.context.scheduling.model-options": _nativeOptions,
    ...withoutNativeOptions
  } = HOST_CAPABILITIES;
  expect(hostCompatibilityIssues(manifest, withoutNativeOptions)).toEqual([
    "Unsupported host capability: yomni.context.scheduling.model-options@1",
  ]);
  expect(HOST_CAPABILITIES["yomni.context.delegation.options"]).toBe(2);
});
