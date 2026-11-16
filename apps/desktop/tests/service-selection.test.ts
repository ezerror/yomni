import { expect, it, vi } from "vitest";
import type {
  PluginContext,
  PluginManifest,
  ServiceHandle,
  PluginUiChange,
} from "@yomni/contracts";
import { parsePluginManifest, PluginRuntime } from "@yomni/plugin-host";

const contract = { contract: "example.inference", apiVersion: 1 };
const binding = (owner: string) => ({
  provider: owner,
  service: `${owner}.inference`,
});
const manifest = (id: string, extra: Partial<PluginManifest> = {}) =>
  parsePluginManifest({
    id,
    name: id,
    version: "1",
    apiVersion: 1,
    main: "index.js",
    declarations: {},
    permissions: ["yomni.fs.read"],
    ...extra,
  });
async function fixture(
  permissions: string[] = ["yomni.fs.read"],
  changes: PluginUiChange[] = [],
) {
  const enabled = new Set([
    "example.consumer",
    "example.alpha",
    "example.beta",
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async () => "storage",
    (event) => changes.push(event),
  );
  const loads = new Map<string, ReturnType<typeof vi.fn>>();
  let context!: PluginContext;
  for (const owner of ["example.alpha", "example.beta"]) {
    const load = vi.fn(async () => ({
      activate: async () => ({
        services: {
          [`${owner}.inference`]: {
            ...contract,
            methods: {
              generate: {
                requiredPermissions: ["yomni.fs.read"],
                call: async (
                  _input: unknown,
                  call: import("@yomni/contracts").ServiceCallContext,
                ) => ({
                  owner,
                  caller: call.caller,
                  activation: !!call.ownerSignal && !call.ownerSignal.aborted,
                }),
              },
            },
          },
        },
      }),
    }));
    loads.set(owner, load);
    runtime.add({
      manifest: manifest(owner, {
        provides: { [`${owner}.inference`]: contract },
      }),
      load,
    });
  }
  runtime.add({
    manifest: manifest("example.consumer", {
      permissions,
      consumes: {
        inference: {
          ...contract,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
        fixed: { ...contract, optional: true },
      },
    }),
    load: async () => ({
      activate: async (value) => {
        context = value;
      },
    }),
  });
  await runtime.reconcile(enabled, {}, new Set(["example.consumer"]));
  return { runtime, context, loads, enabled };
}

it("classifies static selection changes without invalidating declarations or announcing request leases", async () => {
  const changes: PluginUiChange[] = [];
  const f = await fixture(undefined, changes);
  const consumerChanges = () =>
    changes.filter((event) => event.owner === "example.consumer");
  try {
    changes.length = 0;
    const request = new AbortController();
    const operation = await f.context.selectService!(
      "inference",
      binding("example.alpha"),
      { signal: request.signal },
    );
    expect(await operation.call("generate", {})).toMatchObject({
      owner: "example.alpha",
    });
    request.abort();
    expect(consumerChanges()).toEqual([]);

    const previous = await f.context.selectService!(
      "inference",
      binding("example.alpha"),
    );
    await f.context.selectService!("inference", binding("example.alpha"));
    expect(consumerChanges()).toEqual([
      { kind: "connections", owner: "example.consumer" },
    ]);
    f.enabled.delete("example.alpha");
    await f.runtime.reconcile(f.enabled, {}, new Set(["example.consumer"]));
    // Provider revocation keeps the expired selection available to diagnostics.
    expect(consumerChanges()).toHaveLength(1);
    expect(f.runtime.serviceConnections("example.consumer")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          alias: "inference",
          state: "provider-disabled",
        }),
      ]),
    );
    await expect(previous.call("generate", {})).rejects.toThrow();

    f.enabled.add("example.alpha");
    await f.runtime.reconcile(f.enabled, {}, new Set(["example.consumer"]));
    const current = await f.context.selectService!(
      "inference",
      binding("example.alpha"),
    );
    expect(await current.call("generate", {})).toMatchObject({
      owner: "example.alpha",
    });
    await expect(previous.call("generate", {})).rejects.toThrow();
    expect(consumerChanges()).toHaveLength(2);
    f.enabled.delete("example.consumer");
    await f.runtime.reconcile(f.enabled, {}, new Set());
    expect(consumerChanges()).toHaveLength(4);
    expect(
      consumerChanges().every((event) => event.kind === "connections"),
    ).toBe(true);
  } finally {
    await f.runtime.close();
  }
});

it("selects two explicit providers without changing the alias or loading unrelated implementations", async () => {
  const f = await fixture();
  try {
    expect(f.context.services?.inference).toBeUndefined();
    const first = await f.context.selectService!(
      "inference",
      binding("example.alpha"),
    );
    expect(f.loads.get("example.alpha")).toHaveBeenCalledOnce();
    expect(f.loads.get("example.beta")).not.toHaveBeenCalled();
    const second = await f.context.selectService!(
      "inference",
      binding("example.beta"),
    );
    expect(await first.call("generate", {})).toEqual({
      owner: "example.alpha",
      caller: "example.consumer",
      activation: true,
    });
    expect(await second.call("generate", {})).toMatchObject({
      owner: "example.beta",
      caller: "example.consumer",
    });
    expect(
      f.runtime
        .serviceConnections("example.consumer")
        .filter((value) => value.alias === "inference"),
    ).toEqual([
      expect.objectContaining({
        selection: "operation",
        binding: binding("example.alpha"),
        state: "connected",
      }),
      expect.objectContaining({
        selection: "operation",
        binding: binding("example.beta"),
        state: "connected",
      }),
    ]);
    expect(f.context.services?.inference).toBeUndefined();
  } finally {
    await f.runtime.close();
  }
});

it("does not let selection introduce a contract or replace a static alias", async () => {
  const f = await fixture();
  try {
    await expect(
      f.context.selectService!("missing", binding("example.alpha")),
    ).rejects.toThrow("declared optional dynamic");
    await expect(
      f.context.selectService!("fixed", binding("example.alpha")),
    ).rejects.toThrow("declared optional dynamic");
    await expect(
      f.context.selectService!("inference", {
        ...binding("example.alpha"),
        service: "example.beta.inference",
      }),
    ).rejects.toThrow("not declared");
    expect(f.loads.get("example.alpha")).not.toHaveBeenCalled();
  } finally {
    await f.runtime.close();
  }
});

it("never enables a disabled provider or grants its method permissions", async () => {
  const f = await fixture([]);
  try {
    f.enabled.delete("example.beta");
    await expect(
      f.context.selectService!("inference", binding("example.beta")),
    ).rejects.toThrow("not enabled");
    expect(f.loads.get("example.beta")).not.toHaveBeenCalled();
    await expect(
      f.context.selectService!("inference", binding("example.alpha")),
    ).rejects.toThrow("permission");
  } finally {
    await f.runtime.close();
  }
});

it("pins both provider generations and the selection's cancellation scope", async () => {
  const f = await fixture();
  try {
    const abort = new AbortController();
    const scoped = await f.context.selectService!(
      "inference",
      binding("example.alpha"),
      { signal: abort.signal },
    );
    abort.abort(new Error("Request ended"));
    await expect(scoped.call("generate", {})).rejects.toThrow("Request ended");
    expect(
      f.runtime
        .serviceConnections("example.consumer")
        .filter((value) => value.alias === "inference"),
    ).toEqual([expect.objectContaining({ state: "binding-ambiguous" })]);
    const old = await f.context.selectService!(
      "inference",
      binding("example.alpha"),
    );
    f.enabled.delete("example.alpha");
    await f.runtime.reconcile(f.enabled, {}, new Set(["example.consumer"]));
    f.enabled.add("example.alpha");
    await f.runtime.reconcile(f.enabled, {}, new Set(["example.consumer"]));
    await f.runtime.demand("example.alpha");
    expect(
      f.runtime
        .serviceConnections("example.consumer")
        .find((value) => value.alias === "inference"),
    ).toMatchObject({ state: "selection-expired", restartRequired: false });
    const current = await f.context.selectService!(
      "inference",
      binding("example.alpha"),
    );
    await expect(old.call("generate", {})).rejects.toThrow();
    expect(await current.call("generate", {})).toMatchObject({
      owner: "example.alpha",
    });
  } finally {
    await f.runtime.close();
  }
});

it("does not revive a selector captured from a previous consumer activation", async () => {
  const f = await fixture();
  try {
    const select = f.context.selectService!;
    f.enabled.delete("example.consumer");
    await f.runtime.reconcile(f.enabled, {}, new Set());
    f.enabled.add("example.consumer");
    await f.runtime.reconcile(f.enabled, {}, new Set(["example.consumer"]));
    await expect(
      select("inference", binding("example.alpha")),
    ).rejects.toThrow();
    expect(f.loads.get("example.alpha")).not.toHaveBeenCalled();
  } finally {
    await f.runtime.close();
  }
});

it.each(["request", "consumer"] as const)(
  "rejects a selection whose %s ends while the provider is loading",
  async (ended) => {
    const f = await fixture();
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const load = f.loads.get("example.alpha")!;
    const original = load.getMockImplementation()!;
    load.mockImplementationOnce(async () => {
      entered();
      await pending;
      return original();
    });
    const abort = new AbortController();
    try {
      const selection = f.context.selectService!(
        "inference",
        binding("example.alpha"),
        { signal: abort.signal },
      );
      const rejected = expect(selection).rejects.toThrow();
      await started;
      if (ended === "request")
        abort.abort(new Error("Request ended during load"));
      else f.enabled.delete("example.consumer");
      release();
      await rejected;
    } finally {
      release();
      await f.runtime.close();
    }
  },
);

it.each([
  { ended: "request", scenario: "one request cancelled" },
  { ended: "consumer", scenario: "one consumer disposed" },
  { ended: "none", scenario: "both selectors active" },
] as const)(
  "shares one provider load between backend selectors with $scenario",
  async ({ ended }) => {
    const f = await fixture();
    let release!: () => void;
    let entered!: () => void;
    const loading = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const load = f.loads.get("example.alpha")!;
    const original = load.getMockImplementation()!;
    load.mockImplementationOnce(async () => {
      entered();
      await loading;
      return original();
    });
    let other!: PluginContext;
    const otherId = "example.other";
    f.runtime.add({
      manifest: manifest(otherId, {
        consumes: {
          inference: {
            ...contract,
            optional: true,
            autoBind: true,
            bindingMode: "dynamic",
          },
        },
      }),
      load: async () => ({
        activate: async (context) => {
          other = context;
        },
      }),
    });
    f.enabled.add(otherId);
    const request = new AbortController();
    let selection: Promise<ServiceHandle> | undefined;
    let surviving: Promise<ServiceHandle> | undefined;
    try {
      await f.runtime.reconcile(
        f.enabled,
        {},
        new Set(["example.consumer", otherId]),
      );
      const lifetime = f.runtime.lifetime("example.consumer");
      selection = f.context.selectService!(
        "inference",
        binding("example.alpha"),
        { signal: request.signal },
      );
      const rejected =
        ended === "none"
          ? undefined
          : expect(selection).rejects.toThrow(
              ended === "request" ? "request ended" : "consumer closed",
            );
      await started;
      surviving = other.selectService!("inference", binding("example.alpha"));
      if (ended === "request") request.abort(new Error("request ended"));
      else if (ended === "consumer")
        await lifetime.dispose(new Error("consumer closed"));
      await rejected;
      expect(f.runtime.available("example.alpha")).toBe(false);
      release();
      const handle = await surviving;
      expect(await handle.call("generate", {})).toMatchObject({
        owner: "example.alpha",
        caller: otherId,
      });
      if (ended === "none") {
        const first = await selection;
        expect(await first.call("generate", {})).toMatchObject({
          owner: "example.alpha",
          caller: "example.consumer",
        });
      }
      expect(load).toHaveBeenCalledOnce();
    } finally {
      release();
      await Promise.allSettled([selection, surviving]);
      await f.runtime.close();
    }
  },
);
