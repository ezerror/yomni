import { describe, it, expect, vi } from "vitest";
import {
  ServiceRegistry,
  SERVICE_CALL_TIMEOUT_MS,
} from "../../../packages/plugin-host/src/service-registry";
import type {
  PluginPermission,
  PluginService,
  ServiceCallContext,
} from "@anypal/contracts";

const service = (
  options: {
    apiVersion?: number;
    permissions?: string[];
    call?: (input: unknown, context: ServiceCallContext) => Promise<unknown>;
  } = {},
): PluginService => ({
  contract: "example.test",
  apiVersion: options.apiVersion ?? 1,
  methods: {
    run: {
      ...(options.permissions
        ? { requiredPermissions: options.permissions as PluginPermission[] }
        : {}),
      call: options.call ?? (async (input) => input),
    },
  },
});

const holds =
  (permissions: string[] = []) =>
  (): ReadonlySet<PluginPermission> =>
    new Set(permissions as PluginPermission[]);

const handleFor = (
  registry: ServiceRegistry,
  name: string,
  apiVersion = 1,
  consumer = "consumer",
) =>
  registry.handles(
    consumer,
    { service: { contract: "example.test", apiVersion } },
    undefined,
    {
      service: {
        provider: name.slice(0, name.lastIndexOf(".")),
        service: name,
      },
    },
  ).service;

describe("plugin services", () => {
  it("keeps the namespace to its owner and refuses duplicates", () => {
    const registry = new ServiceRegistry(() => true);
    expect(() => registry.register("a.b", { "other.svc": service() })).toThrow(
      /owner/,
    );
    expect(() =>
      registry.register("a.b", { "a.b.svc": service({ apiVersion: 0 }) }),
    ).toThrow(/apiVersion/);
    registry.register("a.b", { "a.b.svc": service() });
    expect(() => registry.register("a.b", { "a.b.svc": service() })).toThrow(
      /Duplicate/,
    );
  });

  it("injects only on an exact apiVersion match", () => {
    const registry = new ServiceRegistry(() => true);
    registry.register("provider", {
      "provider.recall": service({ apiVersion: 2 }),
    });
    expect(handleFor(registry, "provider.recall", 1)).toBeUndefined();
    expect(handleFor(registry, "provider.recall", 2)?.apiVersion).toBe(2);
    expect(registry.resolve("provider.recall")?.apiVersion).toBe(2);
  });

  it("does not amplify permissions: the caller must hold the same ones", async () => {
    const registry = new ServiceRegistry(() => true, holds(["pal.fs.read"]));
    registry.register("provider", {
      "provider.spawn": service({ permissions: ["pal.process.spawn"] }),
    });
    expect(handleFor(registry, "provider.spawn")).toBeUndefined();

    const allowed = new ServiceRegistry(
      () => true,
      holds(["pal.process.spawn"]),
    );
    allowed.register("provider", {
      "provider.spawn": service({ permissions: ["pal.process.spawn"] }),
    });
    expect(handleFor(allowed, "provider.spawn")).toBeDefined();
  });

  it("hides a service whose provider is unavailable, and fails a call made anyway", async () => {
    let live = true;
    const registry = new ServiceRegistry(
      (owner) => owner === "consumer" || live,
    );
    registry.register("provider", { "provider.recall": service() });
    const handle = handleFor(registry, "provider.recall");
    expect(handle).toBeDefined();
    live = false;
    await expect(handle!.call("run", {})).rejects.toThrow(
      "Service unavailable",
    );
    expect(handleFor(registry, "provider.recall")).toBeUndefined();
  });

  it("discards a call whose provider goes away mid-flight", async () => {
    let live = true;
    const registry = new ServiceRegistry(
      (owner) => owner === "consumer" || live,
    );
    registry.register("provider", {
      "provider.recall": service({
        call: async () => {
          live = false;
          return "stale";
        },
      }),
    });
    await expect(
      handleFor(registry, "provider.recall")!.call("run", {}),
    ).rejects.toThrow("Service unavailable");
  });

  it("bounds mutual recursion by call depth", async () => {
    const registry = new ServiceRegistry(() => true);
    const bounce = (own: string, other: string): PluginService => ({
      contract: "example.test",
      apiVersion: 1,
      methods: {
        run: {
          call: async (input, context) => {
            const next = handleFor(registry, other, 1, own);
            return next!.call(
              "run",
              input,
              context.projectId === undefined
                ? {}
                : { projectId: context.projectId },
            );
          },
        },
      },
    });
    registry.register("a", { "a.ping": bounce("a", "b.pong") });
    registry.register("b", { "b.pong": bounce("b", "a.ping") });
    await expect(
      handleFor(registry, "b.pong", 1, "a")!.call("run", {}),
    ).rejects.toThrow(/depth/);
  });

  it("rejects input and result that cannot be structured-cloned", async () => {
    const registry = new ServiceRegistry(() => true);
    registry.register("provider", { "provider.echo": service() });
    const echo = handleFor(registry, "provider.echo")!;
    await expect(echo.call("run", { fn: () => {} })).rejects.toThrow(
      /input must be structured-cloneable/,
    );

    const leaking = new ServiceRegistry(() => true);
    leaking.register("provider", {
      "provider.leak": service({ call: async () => ({ fn: () => {} }) }),
    });
    await expect(
      handleFor(leaking, "provider.leak")!.call("run", {}),
    ).rejects.toThrow(/result must be structured-cloneable/);
  });

  it("rejects a call whose provider ignores the abort signal", async () => {
    vi.useFakeTimers();
    try {
      const registry = new ServiceRegistry(() => true);
      registry.register("provider", {
        "provider.hang": service({ call: () => new Promise(() => {}) }),
      });
      const outcome = handleFor(registry, "provider.hang")!
        .call("run", {})
        .then(
          () => undefined,
          (cause: unknown) => cause,
        );
      await vi.advanceTimersByTimeAsync(SERVICE_CALL_TIMEOUT_MS + 1);
      expect(String(await outcome)).toMatch(/timed out/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates the caller's cancellation into the provider", async () => {
    const registry = new ServiceRegistry(() => true);
    let seen: AbortSignal | undefined;
    registry.register("provider", {
      "provider.recall": service({
        call: (_input, context) =>
          new Promise((_resolve, reject) => {
            seen = context.signal;
            context.signal.addEventListener(
              "abort",
              () => reject(context.signal.reason),
              { once: true },
            );
          }),
      }),
    });
    const controller = new AbortController();
    const outcome = handleFor(registry, "provider.recall")!
      .call("run", {}, { signal: controller.signal })
      .then(
        () => undefined,
        (cause: unknown) => cause,
      );
    controller.abort(new Error("cancelled by caller"));
    expect(String(await outcome)).toMatch(/cancelled by caller/);
    expect(seen?.aborted).toBe(true);
  });

  it("releases the table on dispose and passes scope through to the provider", async () => {
    const registry = new ServiceRegistry(() => true);
    let received: ServiceCallContext | undefined;
    const dispose = registry.register("provider", {
      "provider.recall": service({
        call: async (input, context) => {
          received = context;
          return { input, caller: context.caller, depth: context.depth };
        },
      }),
    });
    const handle = handleFor(registry, "provider.recall")!;
    await expect(
      handle.call("run", { query: "x" }, { projectId: "p", sessionId: "s" }),
    ).resolves.toEqual({ input: { query: "x" }, caller: "consumer", depth: 1 });
    expect(received?.projectId).toBe("p");
    expect(received?.sessionId).toBe("s");
    dispose();
    expect(registry.resolve("provider.recall")).toBeUndefined();
    // Disposal is "gone", not "no such method": the two failures stay distinct.
    await expect(handle.call("run", {})).rejects.toThrow(
      /Service unavailable: provider\.recall/,
    );
  });

  it("reports an unknown method without running anything", async () => {
    const registry = new ServiceRegistry(() => true);
    const run = vi.fn(async () => "ran");
    registry.register("provider", {
      "provider.recall": service({ call: run }),
    });
    await expect(
      handleFor(registry, "provider.recall")!.call("missing", {}),
    ).rejects.toThrow(/Unknown service method/);
    expect(run).not.toHaveBeenCalled();
  });
});
