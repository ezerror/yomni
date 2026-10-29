import { expect, it } from "vitest";
import {
  HOST_CAPABILITIES,
  hostCompatibilityIssues,
  type PluginManifest,
} from "@anypal/contracts";
import { publicModelOption } from "../src/main/services/public-model-option";
import { reasoningOptionProfile } from "./fixtures/reasoning-option-profile";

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
    requiresHost: { "pal.context.delegation.options": 2 },
  };
  expect(hostCompatibilityIssues(manifest)).toEqual([]);
  expect(
    hostCompatibilityIssues(manifest, {
      ...HOST_CAPABILITIES,
      "pal.context.delegation.options": 1,
    }),
  ).toEqual(["Unsupported host capability: pal.context.delegation.options@2"]);
  expect(
    hostCompatibilityIssues({
      ...manifest,
      requiresHost: { "pal.context.delegation.options": 1 },
    }),
  ).toEqual([]);
});
