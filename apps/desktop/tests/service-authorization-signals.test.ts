import { getEventListeners } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import type {
  PluginFinalizationLease,
  PluginService,
  ServiceCallContext,
} from "@anypal/contracts";
import {
  ServiceRegistry,
  type ServiceAuthorization,
} from "../../../packages/plugin-host/src/service-registry";

afterEach(() => vi.restoreAllMocks());

function authorization() {
  const ordinary = new AbortController();
  const completion = new AbortController();
  const available = vi.fn((_completing?: boolean) => true);
  const value: ServiceAuthorization = {
    grantedPermissions: ["example.read"],
    signal: ordinary.signal,
    completionSignal: completion.signal,
    available,
  };
  return { value, ordinary, completion, available };
}
function fixture(
  call: NonNullable<PluginService["methods"][string]>["call"] = async (value) =>
    value,
  callerAuthority?: ConstructorParameters<typeof ServiceRegistry>[8],
  release?: () => void,
) {
  const contexts: ServiceCallContext[] = [];
  const consumer = authorization(),
    provider = authorization();
  const authorizations = new Map([
    ["consumer", consumer.value],
    ["provider", provider.value],
  ]);
  const disabled = new Set<string>();
  const operations = new Set<AbortController>();
  let finalization: PluginFinalizationLease | undefined;
  const completion = new AbortController();
  const cleanup = vi.fn();
  const emitters: ((value: unknown) => void)[] = [];
  const registry = new ServiceRegistry(
    (owner) => !disabled.has(owner),
    () => new Set(["example.read"]),
    (_owner, _project, controller) => {
      operations.add(controller);
      return () => {
        operations.delete(controller);
        release?.();
      };
    },
    (owner) => !disabled.has(owner),
    undefined,
    () => ({ signal: completion.signal, available: () => true }),
    () => finalization,
    undefined,
    callerAuthority,
    (owner) => authorizations.get(owner),
  );
  const dispose = registry.register("provider", {
    "provider.api": {
      contract: "example.api",
      apiVersion: 1,
      methods: {
        read: {
          requiredPermissions: ["example.read"],
          call: async (value, context) => {
            contexts.push(context);
            return call(value, context);
          },
        },
      },
      events: {
        changed: {
          completion: true,
          requiredPermissions: ["example.read"],
          subscribe(emit, context) {
            contexts.push(context);
            emitters.push(emit);
            return cleanup;
          },
        },
      },
    },
  });
  const handle = () =>
    registry.handles(
      "consumer",
      { api: { contract: "example.api", apiVersion: 1 } },
      undefined,
      { api: { provider: "provider", service: "provider.api" } },
    ).api!;
  return {
    contexts,
    consumer,
    provider,
    authorizations,
    disabled,
    operations,
    registry,
    handle,
    dispose,
    cleanup,
    emitters,
    completion,
    finalize(lease: PluginFinalizationLease) {
      finalization = lease;
    },
  };
}

it("creates one pure authorization combination per signal pair while retaining independent request signals", async () => {
  const f = fixture();
  const any = vi.spyOn(AbortSignal, "any");
  const handle = f.handle();
  for (let i = 0; i < 32; i++) expect(await handle.call("read", i)).toBe(i);
  expect(new Set(f.contexts.map((c) => c.authorizationSignal)).size).toBe(1);
  expect(new Set(f.contexts.map((c) => c.signal)).size).toBe(32);
  expect(
    any.mock.calls.filter(
      ([signals]) =>
        signals.length === 2 &&
        signals[0] === f.consumer.ordinary.signal &&
        signals[1] === f.provider.ordinary.signal,
    ),
  ).toHaveLength(1);
  expect(f.contexts.every((c) => c.signal.aborted)).toBe(true);
  expect(f.contexts[0]!.authorizationSignal!.aborted).toBe(false);
  expect(f.operations.size).toBe(0);
  for (const source of [f.consumer.ordinary, f.provider.ordinary])
    expect(getEventListeners(source.signal, "abort")).toHaveLength(0);
  f.dispose();
});

it("returns the existing signal for one authorization or an identical consumer/provider signal", async () => {
  const f = fixture();
  f.authorizations.delete("consumer");
  await f.handle().call("read", null);
  expect(f.contexts.at(-1)!.authorizationSignal).toBe(
    f.provider.ordinary.signal,
  );
  f.authorizations.set("consumer", f.provider.value);
  await f.handle().call("read", null);
  expect(f.contexts.at(-1)!.authorizationSignal).toBe(
    f.provider.ordinary.signal,
  );
  f.dispose();
});

it("rejects live disablement and permission withdrawal and separates replacement authorization epochs", async () => {
  const f = fixture();
  const handle = f.handle();
  await handle.call("read", null);
  const previous = f.contexts.at(-1)!.authorizationSignal!;
  f.disabled.add("consumer");
  await expect(handle.call("read", null)).rejects.toMatchObject({
    code: "DISABLED",
  });
  f.disabled.clear();
  f.consumer.available.mockReturnValue(false);
  await expect(handle.call("read", null)).rejects.toMatchObject({
    code: "PERMISSION",
  });
  f.consumer.ordinary.abort(new Error("Permission withdrawn"));
  expect(previous.aborted).toBe(true);
  const replacement = authorization();
  f.authorizations.set("consumer", replacement.value);
  await f.handle().call("read", null);
  const current = f.contexts.at(-1)!.authorizationSignal!;
  expect(current).not.toBe(previous);
  expect(current.aborted).toBe(false);
  f.provider.ordinary.abort(new Error("Provider stopped"));
  expect(current.aborted).toBe(true);
  expect(f.operations.size).toBe(0);
  f.dispose();
});

it("does not cancel a concurrent call when another request sharing authorization is cancelled", async () => {
  const pending = new Map<string, () => void>();
  const f = fixture(
    (value) =>
      new Promise((resolve) => {
        pending.set(String(value), () => resolve(value));
      }),
  );
  const handle = f.handle();
  const request = new AbortController();
  const first = handle.call("read", "first", { signal: request.signal });
  const firstResult = expect(first).rejects.toThrow("Request cancelled");
  const second = handle.call("read", "second");
  expect(f.contexts[0]!.authorizationSignal).toBe(
    f.contexts[1]!.authorizationSignal,
  );
  request.abort(new Error("Request cancelled"));
  await firstResult;
  expect(f.contexts[1]!.signal.aborted).toBe(false);
  expect(f.contexts[1]!.authorizationSignal!.aborted).toBe(false);
  pending.get("first")!();
  pending.get("second")!();
  expect(await second).toBe("second");
  expect(f.operations.size).toBe(0);
  f.dispose();
});

it("selects completion epochs separately and preserves terminal delivery while ordinary epochs quiesce", async () => {
  const f = fixture();
  const handle = f.handle();
  await handle.call("read", null);
  const ordinary = f.contexts.at(-1)!.authorizationSignal!;
  const first = handle.subscribe("changed"),
    second = handle.subscribe("changed");
  const finishing = f.contexts.at(-1)!.authorizationSignal!;
  expect(finishing).not.toBe(ordinary);
  expect(f.contexts.at(-2)!.authorizationSignal).toBe(finishing);
  f.consumer.ordinary.abort();
  f.provider.ordinary.abort();
  expect(ordinary.aborted).toBe(true);
  expect(finishing.aborted).toBe(false);
  f.disabled.add("consumer");
  f.disabled.add("provider");
  f.emitters[0]!("terminal");
  expect((await first.next()).value).toBe("terminal");
  f.provider.completion.abort(new Error("Completion revoked"));
  expect(finishing.aborted).toBe(true);
  await expect(second.next()).rejects.toThrow("Completion revoked");
  await first.return?.();
  expect(f.cleanup).toHaveBeenCalledTimes(2);
  expect(f.operations.size).toBe(0);
  f.dispose();
});

it("uses completion signals for a finalization lease without caching the lease deadline", async () => {
  const f = fixture();
  const handle = f.handle();
  await handle.call("read", null);
  const ordinary = f.contexts.at(-1)!.authorizationSignal!;
  const deadline = new AbortController();
  const lease: PluginFinalizationLease = {
    generation: Symbol("generation"),
    deadline: Number.POSITIVE_INFINITY,
    signal: deadline.signal,
    assertActive: () => deadline.signal.throwIfAborted(),
  };
  f.finalize(lease);
  f.consumer.ordinary.abort();
  f.provider.ordinary.abort();
  await handle.call("read", null);
  const completion = f.contexts.at(-1)!.authorizationSignal!;
  expect(completion).not.toBe(ordinary);
  expect(f.contexts.at(-1)!.finalization).toBe(lease);
  deadline.abort(new Error("Finalization ended"));
  await expect(handle.call("read", null)).rejects.toThrow("Finalization ended");
  expect(completion.aborted).toBe(false);
  expect(f.operations.size).toBe(0);
  f.dispose();
});

it("releases failed RPC operations without revoking their reusable authorization signal", async () => {
  const error = new Error("Business failure");
  const f = fixture(async () => {
    throw error;
  });
  const handle = f.handle();
  for (let i = 0; i < 24; i++)
    await expect(handle.call("read", null)).rejects.toBe(error);
  expect(f.operations.size).toBe(0);
  expect(new Set(f.contexts.map((c) => c.authorizationSignal)).size).toBe(1);
  expect(f.contexts.every((c) => c.signal.aborted)).toBe(true);
  expect(f.contexts[0]!.authorizationSignal!.aborted).toBe(false);
  for (const source of [f.consumer.ordinary, f.provider.ordinary])
    expect(getEventListeners(source.signal, "abort")).toHaveLength(0);
  f.dispose();
});

it("shares source listeners across 120 calls and releases every registration after cancellation and provider stop", async () => {
  const pending: (() => void)[] = [];
  const f = fixture(
    () => new Promise((resolve) => pending.push(() => resolve(null))),
  );
  const warnings: Error[] = [];
  const warning = (value: Error) => warnings.push(value);
  process.on("warning", warning);
  const shared = new AbortController(),
    individual = new AbortController();
  try {
    const handle = f.handle();
    const calls = Array.from({ length: 120 }, (_, index) =>
      handle
        .call("read", index, {
          signal: index === 0 ? individual.signal : shared.signal,
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        ),
    );
    expect(f.operations.size).toBe(120);
    for (const source of [
      shared,
      individual,
      f.consumer.ordinary,
      f.provider.ordinary,
    ])
      expect(getEventListeners(source.signal, "abort")).toHaveLength(1);
    const reason = new Error("One request cancelled");
    individual.abort(reason);
    expect(await calls[0]).toBe(reason);
    expect(f.contexts.slice(1).every((c) => !c.signal.aborted)).toBe(true);
    expect(getEventListeners(individual.signal, "abort")).toHaveLength(0);
    expect(getEventListeners(shared.signal, "abort")).toHaveLength(1);
    f.dispose();
    for (const error of await Promise.all(calls.slice(1)))
      expect(error).toMatchObject({ code: "UNAVAILABLE" });
    for (const resolve of pending) resolve();
    await new Promise(setImmediate);
    expect(f.operations.size).toBe(0);
    for (const source of [
      shared,
      individual,
      f.consumer.ordinary,
      f.provider.ordinary,
    ])
      expect(getEventListeners(source.signal, "abort")).toHaveLength(0);
    expect(warnings).toEqual([]);
  } finally {
    f.dispose();
    for (const resolve of pending) resolve();
    process.off("warning", warning);
  }
});

it("broadcasts the first authorization withdrawal reason to 120 pending calls", async () => {
  const pending: (() => void)[] = [];
  const f = fixture(
    () => new Promise((resolve) => pending.push(() => resolve(null))),
  );
  const handle = f.handle();
  const calls = Array.from({ length: 120 }, () =>
    handle.call("read", null).catch((error: unknown) => error),
  );
  const first = new Error("Consumer permission withdrawn");
  f.consumer.ordinary.abort(first);
  f.provider.ordinary.abort(new Error("Provider stopped later"));
  for (const error of await Promise.all(calls)) expect(error).toBe(first);
  expect(f.contexts.every((c) => c.signal.reason === first)).toBe(true);
  for (const resolve of pending) resolve();
  expect(f.operations.size).toBe(0);
  for (const source of [f.consumer.ordinary, f.provider.ordinary])
    expect(getEventListeners(source.signal, "abort")).toHaveLength(0);
  f.dispose();
});

it("keeps 120 completion channels live through ordinary quiesce and detaches all sources on close or revoke", async () => {
  const f = fixture();
  const handle = f.handle();
  const channels = Array.from({ length: 120 }, () =>
    handle.subscribe("changed"),
  );
  const sources = [f.consumer.completion, f.provider.completion, f.completion];
  for (const source of sources)
    expect(getEventListeners(source.signal, "abort")).toHaveLength(1);
  f.consumer.ordinary.abort();
  f.provider.ordinary.abort();
  f.disabled.add("consumer");
  f.disabled.add("provider");
  for (const emit of f.emitters) emit("terminal");
  for (const channel of channels)
    expect((await channel.next()).value).toBe("terminal");
  for (const channel of channels.slice(0, 60)) await channel.return?.();
  expect(f.operations.size).toBe(60);
  for (const source of sources)
    expect(getEventListeners(source.signal, "abort")).toHaveLength(1);
  const reason = new Error("Completion revoked");
  f.provider.completion.abort(reason);
  for (const channel of channels.slice(60))
    await expect(channel.next()).rejects.toBe(reason);
  expect(f.cleanup).toHaveBeenCalledTimes(120);
  expect(f.operations.size).toBe(0);
  for (const source of sources)
    expect(getEventListeners(source.signal, "abort")).toHaveLength(0);
  f.dispose();
});

it("removes source registrations even when a provider's subscription cleanup throws", async () => {
  const f = fixture();
  f.cleanup.mockImplementation(() => {
    throw new Error("Provider cleanup failed");
  });
  const channel = f.handle().subscribe("changed");
  await channel.return?.();
  expect(f.cleanup).toHaveBeenCalledOnce();
  expect(f.operations.size).toBe(0);
  for (const source of [
    f.consumer.completion,
    f.provider.completion,
    f.completion,
  ])
    expect(getEventListeners(source.signal, "abort")).toHaveLength(0);
  f.dispose();
});

it("keeps source priority for already aborted inputs and unwinds earlier registrations", async () => {
  const f = fixture();
  const request = new AbortController();
  const first = new Error("Request already cancelled");
  request.abort(first);
  f.provider.ordinary.abort(new Error("Provider already revoked"));
  await expect(
    f.handle().call("read", null, { signal: request.signal }),
  ).rejects.toBe(first);
  expect(f.contexts).toHaveLength(0);
  expect(f.operations.size).toBe(0);
  expect(getEventListeners(f.consumer.ordinary.signal, "abort")).toHaveLength(
    0,
  );
  f.dispose();
});

it("unwinds source listeners and tracking when admission or input serialization throws", async () => {
  const reason = new Error("Caller authority expired");
  const denied = fixture(undefined, () => {
    throw reason;
  });
  await expect(denied.handle().call("read", null)).rejects.toBe(reason);
  expect(denied.operations.size).toBe(0);
  for (const source of [denied.consumer.ordinary, denied.provider.ordinary])
    expect(getEventListeners(source.signal, "abort")).toHaveLength(0);
  denied.dispose();

  const f = fixture();
  await expect(f.handle().call("read", () => {})).rejects.toMatchObject({
    code: "SERIALIZATION",
  });
  expect(f.operations.size).toBe(0);
  expect(f.contexts).toHaveLength(0);
  for (const source of [f.consumer.ordinary, f.provider.ordinary])
    expect(getEventListeners(source.signal, "abort")).toHaveLength(0);
  f.dispose();
});

it("detaches request sources when a tracking release throws and preserves the release error", async () => {
  const reason = new Error("Tracking release failed");
  const release = vi.fn<() => void>(() => {
    throw reason;
  });
  const f = fixture(undefined, undefined, release);
  const handle = f.handle();
  await expect(handle.call("read", "first")).rejects.toBe(reason);
  expect(f.contexts[0]!.signal.aborted).toBe(true);
  expect(f.contexts[0]!.authorizationSignal!.aborted).toBe(false);
  expect(f.operations.size).toBe(0);
  for (const source of [f.consumer.ordinary, f.provider.ordinary])
    expect(getEventListeners(source.signal, "abort")).toHaveLength(0);

  release.mockImplementation(() => {});
  expect(await handle.call("read", "next")).toBe("next");
  expect(f.contexts[1]!.authorizationSignal).toBe(
    f.contexts[0]!.authorizationSignal,
  );
  expect(f.operations.size).toBe(0);
  for (const source of [f.consumer.ordinary, f.provider.ordinary])
    expect(getEventListeners(source.signal, "abort")).toHaveLength(0);
  f.dispose();
});
