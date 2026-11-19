import { expect, it } from "vitest";
import type { ConnectionAdapterDescriptor } from "@yomni/contracts";
import { supplierBrandId, supplierDirectory } from "../ui/supplier-directory";

const adapter: ConnectionAdapterDescriptor = {
  id: "external-cli",
  name: "Native account login",
  executable: "native-cli",
  providerId: "openai-codex",
  protocol: "codex-app-server",
  capabilities: {
    subscriptionInference: true,
    isolatedLogin: true,
    modelDiscovery: true,
    manualModels: false,
    resume: true,
    approvals: true,
  },
};

it("groups API, account and native login routes under one supplier brand", () => {
  const vendor = {
    id: "openai-codex",
    name: "ChatGPT",
    loginLabel: "Sign in",
    accounts: [],
  };
  const directory = supplierDirectory([vendor], [adapter]);
  const openai = directory.filter((entry) => entry.id === "openai");
  expect(openai).toHaveLength(1);
  expect(openai[0]?.preset?.baseUrl).toBe("https://api.openai.com/v1");
  expect(openai[0]?.accounts).toEqual([vendor]);
  expect(openai[0]?.adapters).toEqual([adapter]);
  expect(directory.some((entry) => entry.id === "openai-codex")).toBe(false);
});

it("keeps an unfamiliar account supplier discoverable without inventing an API route", () => {
  const vendor = {
    id: "example-account",
    name: "Example account",
    loginLabel: "Connect",
    accounts: [],
  };
  const directory = supplierDirectory(
    [vendor],
    [
      {
        ...adapter,
        providerId: "unavailable-native",
        capabilities: { ...adapter.capabilities, subscriptionInference: false },
      },
    ],
  );
  expect(directory.find((entry) => entry.id === vendor.id)).toEqual({
    id: vendor.id,
    name: vendor.name,
    accounts: [vendor],
    adapters: [],
  });
  expect(directory.some((entry) => entry.id === "unavailable-native")).toBe(
    false,
  );
  expect(supplierBrandId("new-provider")).toBe("new-provider");
});
