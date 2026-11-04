import { getEventListeners } from "node:events";
import { expect, it, vi } from "vitest";
import type { ServiceCallContext } from "@anypal/contracts/plugin";
import type { ModelProviderPublication } from "@anypal/contracts/model-profiles";
import { ModelProviders } from "../src/providers";

const publication = (): ModelProviderPublication => ({
  id: "api",
  kind: "api",
  protocols: ["openai-chat"],
  service: {
    id: "example.provider.inference",
    contract: "example.inference",
    apiVersion: 1,
  },
  profiles: [
    {
      id: "example.profile",
      name: "Example",
      enabled: true,
      protocol: "openai-chat",
      baseUrl: "https://example.invalid/v1",
      defaultModel: "model",
      models: ["model"],
      hasApiKey: false,
      updatedAt: "2026-11-04T00:00:00Z",
    },
  ],
});
const context = (ownerSignal: AbortSignal): ServiceCallContext => ({
  caller: "example.provider",
  ownerSignal,
  signal: new AbortController().signal,
  depth: 0,
});

it("retains the same live connection and listener for equivalent publications", () => {
  const changed = vi.fn(),
    providers = new ModelProviders(changed),
    owner = new AbortController();
  const value = publication(),
    first = providers.publish(value, context(owner.signal), new Set());
  const retainedProfile = providers.profiles()[0];
  for (let index = 0; index < 20; ++index)
    expect(
      providers.publish(
        structuredClone(value),
        context(owner.signal),
        new Set(),
      ),
    ).toBe(first);
  expect(providers.profiles()[0]).toBe(retainedProfile);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(getEventListeners(owner.signal, "abort")).toHaveLength(1);
  owner.abort();
  expect(providers.profiles()).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(getEventListeners(owner.signal, "abort")).toHaveLength(0);
});

it("publishes real metadata changes and keeps the stored snapshot isolated", () => {
  const changed = vi.fn(),
    providers = new ModelProviders(changed),
    owner = new AbortController();
  const value = publication(),
    first = providers.publish(value, context(owner.signal), new Set());
  const updated = {
    ...value,
    profiles: value.profiles.map((profile) => ({
      ...profile,
      name: "Renamed",
      enabled: false,
    })),
  };
  expect(providers.profiles()[0]?.name).toBe("Example");
  expect(providers.publish(updated, context(owner.signal), new Set())).not.toBe(
    first,
  );
  expect(providers.profiles()[0]).toMatchObject({
    name: "Renamed",
    enabled: false,
  });
  expect(changed).toHaveBeenCalledTimes(2);
  expect(getEventListeners(owner.signal, "abort")).toHaveLength(1);
  providers.close();
  expect(getEventListeners(owner.signal, "abort")).toHaveLength(0);
});

it("replaces equal metadata for a different owner activation and revokes only the current entry", () => {
  const changed = vi.fn(),
    providers = new ModelProviders(changed);
  const oldOwner = new AbortController(),
    newOwner = new AbortController(),
    value = publication();
  const first = providers.publish(value, context(oldOwner.signal), new Set());
  const second = providers.publish(
    structuredClone(value),
    context(newOwner.signal),
    new Set(),
  );
  expect(second).not.toBe(first);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(getEventListeners(oldOwner.signal, "abort")).toHaveLength(0);
  oldOwner.abort();
  expect(providers.profiles()).toHaveLength(1);
  expect(changed).toHaveBeenCalledTimes(2);
  newOwner.abort();
  expect(providers.profiles()).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(3);
  expect(() =>
    providers.publish(value, context(newOwner.signal), new Set()),
  ).toThrow();
  const restarted = new AbortController();
  expect(
    providers.publish(value, context(restarted.signal), new Set()),
  ).not.toBe(second);
  expect(providers.profiles()).toHaveLength(1);
  expect(changed).toHaveBeenCalledTimes(4);
  providers.close();
});

it("validates current ownership and profile collisions before returning an equal publication", () => {
  const changed = vi.fn(),
    providers = new ModelProviders(changed),
    owner = new AbortController();
  const value = publication();
  providers.publish(value, context(owner.signal), new Set());
  expect(() =>
    providers.publish(
      structuredClone(value),
      context(owner.signal),
      new Set(["example.profile"]),
    ),
  ).toThrow("Duplicate model profile owner");
  expect(() =>
    providers.publish(
      { ...value, service: { ...value.service, id: "foreign.inference" } },
      context(owner.signal),
      new Set(),
    ),
  ).toThrow("own service");
  expect(changed).toHaveBeenCalledTimes(1);
  expect(providers.profiles()).toHaveLength(1);
  providers.close();
});
