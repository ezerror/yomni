import { describe, expect, it, vi } from "vitest";
import { ServiceRegistry } from "../../../packages/plugin-host/src/service-registry";
import type { PluginService, ServiceCallContext } from "@yomni/contracts";

function setup(service: PluginService, consumerSignal?: AbortSignal) {
  const operations = new Set<AbortController>();
  const registry = new ServiceRegistry(
    () => true,
    () => new Set(),
    (_owner, _project, controller) => {
      operations.add(controller);
      return () => {
        operations.delete(controller);
      };
    },
  );
  const dispose = registry.register("provider", { "provider.text": service });
  const handle = registry.handles(
    "consumer",
    {
      text: {
        contract: service.contract,
        apiVersion: 1,
        ...(service.transport ? { transport: service.transport } : {}),
      },
    },
    undefined,
    { text: { provider: "provider", service: "provider.text" } },
    consumerSignal,
  ).text!;
  return { registry, handle, dispose, operations };
}
const base = (): PluginService => ({
  contract: "example.text",
  apiVersion: 1,
  methods: { run: { call: async (value) => value } },
});
describe("service channels", () => {
  it("captures channel grant membership once but still rejects live authorization withdrawal", async () => {
    let available = true;
    const grants = vi.fn(() => ["example.read"]);
    const authorization = {
      get grantedPermissions() {
        return grants();
      },
      signal: new AbortController().signal,
      completionSignal: new AbortController().signal,
      available: () => available,
    };
    const permissionHeld = vi.fn(() => true);
    const registry = new ServiceRegistry(
      () => true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => authorization,
      permissionHeld,
    );
    const dispose = registry.register("provider", {
      "provider.text": {
        ...base(),
        methods: {
          run: {
            requiredPermissions: ["example.read"],
            call: async () => undefined,
            stream: async function* () {
              while (true) yield "part";
            },
          },
        },
      },
    });
    const handle = registry.handles(
      "consumer",
      { text: { contract: "example.text", apiVersion: 1 } },
      undefined,
      { text: { provider: "provider", service: "provider.text" } },
    ).text!;
    const stream = handle.stream("run", undefined);
    const captured = grants.mock.calls.length;
    const checked = permissionHeld.mock.calls.length;
    for (let i = 0; i < 32; i++)
      expect((await stream.next()).value).toBe("part");
    expect(grants).toHaveBeenCalledTimes(captured);
    expect(permissionHeld).toHaveBeenCalledTimes(checked);
    available = false;
    await expect(stream.next()).rejects.toMatchObject({ code: "PERMISSION" });
    dispose();
  });
  it("reports only live subscribers in the requested scope", async () => {
    const f = setup({
      ...base(),
      events: { changed: { subscribe: () => () => {} } },
    });
    const stream = f.handle.subscribe("changed", {
      projectId: "project-1",
      sessionId: "session-1",
    });
    expect(
      f.registry.hasSubscribers("provider", "provider.text", "changed", {
        projectId: "project-1",
        sessionId: "session-1",
      }),
    ).toBe(true);
    expect(
      f.registry.hasSubscribers("provider", "provider.text", "changed", {
        projectId: "project-1",
        sessionId: "session-2",
      }),
    ).toBe(false);
    await stream.return?.();
    expect(
      f.registry.hasSubscribers("provider", "provider.text", "changed", {
        projectId: "project-1",
        sessionId: "session-1",
      }),
    ).toBe(false);
  });
  it("reports contract, version, transport and permission mismatch without falling back", () => {
    const registry = new ServiceRegistry(() => true);
    registry.register("provider", {
      "provider.text": { ...base(), contract: "example.text" },
    });
    const binding = { provider: "provider", service: "provider.text" };
    for (const [requirement, code] of [
      [{ contract: "other", apiVersion: 1 }, "CONTRACT_MISMATCH"],
      [{ contract: "example.text", apiVersion: 2 }, "VERSION_MISMATCH"],
      [
        {
          contract: "example.text",
          apiVersion: 1,
          transport: "reference" as const,
        },
        "TRANSPORT_MISMATCH",
      ],
    ] as const) {
      try {
        registry.check("consumer", "text", requirement, binding);
        throw new Error("expected failure");
      } catch (error) {
        expect(error).toHaveProperty("code", code);
      }
    }
    expect(() =>
      registry.check("consumer", "text", {
        contract: "example.text",
        apiVersion: 1,
      }),
    ).toThrow(/binding/);
    registry.register("private", {
      "private.text": {
        contract: "example.text",
        apiVersion: 1,
        methods: {
          run: {
            requiredPermissions: ["yomni.process.spawn"],
            call: async () => true,
          },
        },
      },
    });
    expect(() =>
      registry.check(
        "consumer",
        "text",
        { contract: "example.text", apiVersion: 1 },
        { provider: "private", service: "private.text" },
      ),
    ).toThrow(/permission/);
  });
  it("passes references only when both contract endpoints explicitly agree", async () => {
    const registry = new ServiceRegistry(() => true);
    registry.register("provider", {
      "provider.text": {
        ...base(),
        contract: "example.local",
        transport: "reference",
      },
    });
    const binding = {
      text: { provider: "provider", service: "provider.text" },
    };
    expect(
      registry.handles(
        "consumer",
        { text: { contract: "example.local", apiVersion: 1 } },
        undefined,
        binding,
      ).text,
    ).toBeUndefined();
    const handle = registry.handles(
      "consumer",
      {
        text: {
          contract: "example.local",
          apiVersion: 1,
          transport: "reference",
        },
      },
      undefined,
      binding,
    ).text!;
    const reference = { fn: () => 42 };
    expect(await handle.call("run", reference)).toBe(reference);
  });
  it("pins registration identity even when the same provider is registered again", async () => {
    const f = setup(base());
    f.dispose();
    f.registry.register("provider", { "provider.text": base() });
    await expect(f.handle.call("run", "old")).rejects.toThrow(/unavailable/);
  });
  it("supports long calls but lets the caller shorten the provider budget", async () => {
    vi.useFakeTimers();
    try {
      const f = setup({
        contract: "example.text",
        apiVersion: 1,
        methods: {
          run: {
            timeoutMs: 20000,
            call: async () => {
              await new Promise((resolve) => setTimeout(resolve, 8000));
              return 42;
            },
          },
        },
      });
      const result = f.handle.call("run", null);
      await vi.advanceTimersByTimeAsync(5001);
      expect(f.operations.size).toBe(1);
      await vi.advanceTimersByTimeAsync(3000);
      expect(await result).toBe(42);
      expect(f.operations.size).toBe(0);
      const short = f.handle
        .call("run", null, { timeoutMs: 20 })
        .catch((error) => error);
      await vi.advanceTimersByTimeAsync(21);
      expect(await short).toHaveProperty("code", "TIMEOUT");
      expect(f.operations.size).toBe(0);
      f.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
  it("pulls streams only on demand and releases them on early return", async () => {
    let produced = 0;
    let finalized = 0;
    const f = setup({
      contract: "example.text",
      apiVersion: 1,
      methods: {
        run: {
          call: async () => null,
          stream: async function* () {
            try {
              for (let i = 0; i < 3; i++) {
                produced++;
                yield { i };
              }
            } finally {
              finalized++;
            }
          },
        },
      },
    });
    const stream = f.handle.stream("run", null);
    expect(produced).toBe(0);
    expect(f.operations.size).toBe(1);
    expect(await stream.next()).toEqual({ done: false, value: { i: 0 } });
    expect(produced).toBe(1);
    await stream.return!();
    expect(finalized).toBe(1);
    expect(f.operations.size).toBe(0);
    expect(await stream.next()).toEqual({ done: true, value: undefined });
    f.dispose();
  });
  it("cancels a pending pull when the consumer stops even if the provider ignores abort", async () => {
    const consumer = new AbortController();
    const cleanup = vi.fn(async () => ({
      done: true as const,
      value: undefined,
    }));
    let context: ServiceCallContext | undefined;
    const f = setup(
      {
        contract: "example.text",
        apiVersion: 1,
        methods: {
          run: {
            call: async () => null,
            stream: (_input, ctx) => {
              context = ctx;
              return {
                [Symbol.asyncIterator]: () => ({
                  next: () => new Promise(() => {}),
                  return: cleanup,
                }),
              };
            },
          },
        },
      },
      consumer.signal,
    );
    const stream = f.handle.stream("run", null);
    const pending = stream.next().catch((error) => error);
    await expect(stream.next()).rejects.toHaveProperty(
      "code",
      "CONCURRENT_PULL",
    );
    consumer.abort(new Error("consumer stopped"));
    expect(String(await pending)).toContain("consumer stopped");
    expect(context?.signal.aborted).toBe(true);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(f.operations.size).toBe(0);
    f.dispose();
  });
  it("releases idle streams on provider disposal", async () => {
    const cleanup = vi.fn(async () => ({
      done: true as const,
      value: undefined,
    }));
    const f = setup({
      contract: "example.text",
      apiVersion: 1,
      methods: {
        run: {
          call: async () => null,
          stream: () => ({
            [Symbol.asyncIterator]: () => ({
              next: async () => ({ done: false, value: 1 }),
              return: cleanup,
            }),
          }),
        },
      },
    });
    const stream = f.handle.stream("run", null);
    f.dispose();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(f.operations.size).toBe(0);
    await expect(stream.next()).rejects.toThrow(/unavailable/);
  });
  it("buffers event bursts in order without dropping subscriptions at the former queue quota", async () => {
    let emit: (value: unknown) => void = () => {};
    const cleanup = vi.fn();
    const f = setup({
      ...base(),
      events: {
        changed: {
          subscribe: (send) => {
            emit = send;
            return cleanup;
          },
        },
      },
    });
    const stream = f.handle.subscribe("changed");
    const value = { n: 1 };
    emit(value);
    value.n = 99;
    expect((await stream.next()).value).toEqual({ n: 1 });
    for (let i = 0; i < 256; i++) emit(i);
    expect(cleanup).not.toHaveBeenCalled();
    expect(f.operations.size).toBeGreaterThan(0);
    for (let i = 0; i < 256; i++) expect((await stream.next()).value).toBe(i);
    await stream.return?.();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(f.operations.size).toBe(0);
    f.dispose();
  });
  it("retains synchronous event bursts during subscription registration", async () => {
    const cleanup = vi.fn();
    const f = setup({
      ...base(),
      events: {
        changed: {
          subscribe: (emit) => {
            for (let i = 0; i < 256; i++) emit(i);
            return cleanup;
          },
        },
      },
    });
    const stream = f.handle.subscribe("changed");
    expect(cleanup).not.toHaveBeenCalled();
    for (let i = 0; i < 256; i++) expect((await stream.next()).value).toBe(i);
    await stream.return?.();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(f.operations.size).toBe(0);
    f.dispose();
  });
  it("times out unconsumed subscriptions and rejects pre-aborted requests without subscribing", async () => {
    vi.useFakeTimers();
    try {
      const cleanup = vi.fn();
      const subscribe = vi.fn(() => cleanup);
      const f = setup({ ...base(), events: { changed: { subscribe } } });
      const stream = f.handle.subscribe("changed", { timeoutMs: 100 });
      await vi.advanceTimersByTimeAsync(101);
      expect(cleanup).toHaveBeenCalledOnce();
      expect(f.operations.size).toBe(0);
      await expect(stream.next()).rejects.toHaveProperty("code", "TIMEOUT");
      expect(() =>
        f.handle.subscribe("changed", {
          signal: AbortSignal.abort(new Error("cancel")),
        }),
      ).toThrow("cancel");
      expect(subscribe).toHaveBeenCalledOnce();
      f.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps application reads available alongside long-lived UI subscriptions and releases them on close", async () => {
    let saved: unknown;
    const f = setup({
      ...base(),
      methods: {
        read: { call: async () => saved },
        write: {
          call: async (value) => {
            saved = value;
          },
        },
      },
      events: { changed: { subscribe: () => () => {} } },
    });
    const streams = Array.from({ length: 48 }, () =>
      f.handle.subscribe("changed"),
    );
    await f.handle.call("write", { title: "Application preferences" });
    await expect(f.handle.call("read", {})).resolves.toEqual({
      title: "Application preferences",
    });
    await Promise.all(streams.map((stream) => stream.return!()));
    expect(f.operations.size).toBe(0);
    await f.handle.subscribe("changed").return!();
    f.dispose();
  });
});
