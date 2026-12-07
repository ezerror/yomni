import { expect, it } from "vitest";
import type { PluginContext } from "@yomni/contracts";
import { availableHarnesses, harnessCatalogKey } from "../src/harness-catalog";

it("discovers enabled third-party harnesses and verifies runtime ownership and contract", async () => {
  const entries = [
    {
      enabled: true,
      available: true,
      demandable: true,
      generation: 1,
      manifest: {
        id: "example.engine",
        provides: {
          "example.engine.catalog": {
            contract: "yomni.agent.harness",
            apiVersion: 1,
          },
          "example.engine.run": {
            contract: "yomni.agent.runtime",
            apiVersion: 1,
            transport: "reference",
          },
        },
      },
    },
    {
      enabled: false,
      available: false,
      generation: 1,
      manifest: {
        id: "disabled.engine",
        provides: {
          "disabled.engine.catalog": {
            contract: "yomni.agent.harness",
            apiVersion: 1,
          },
        },
      },
    },
  ];
  const host = {
    signal: new AbortController().signal,
    catalog: { list: () => entries },
    selectService: async () => ({
      call: async () => ({ id: "example.engine.run", name: "Example" }),
    }),
  } as unknown as PluginContext;
  expect(await availableHarnesses(host)).toEqual([
    { id: "example.engine.run", name: "Example", provider: "example.engine" },
  ]);
  const before = harnessCatalogKey(host);
  entries[0]!.enabled = false;
  expect(harnessCatalogKey(host)).not.toBe(before);
  expect(await availableHarnesses(host)).toEqual([]);
});

it("does not accept a metadata provider redirecting to another plugin's runtime", async () => {
  const host = {
    signal: new AbortController().signal,
    catalog: {
      list: () => [
        {
          enabled: true,
          available: true,
          manifest: {
            id: "example",
            provides: {
              "example.catalog": {
                contract: "yomni.agent.harness",
                apiVersion: 1,
              },
            },
          },
        },
      ],
    },
    selectService: async () => ({
      call: async () => ({ id: "example.route", runtimeId: "other.run", name: "Other" }),
    }),
  } as unknown as PluginContext;
  expect(await availableHarnesses(host)).toEqual([]);
});
