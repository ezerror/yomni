import { expect, it } from "vitest";
import { build } from "esbuild";
import { PluginRuntime } from "@anypal/plugin-host";

it("builds the complete generic runtime without Agent adapters or any Agent implementation", async () => {
  const result = await build({
    stdin: {
      contents:
        'export { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";',
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: "node",
    write: false,
    metafile: true,
  });
  const inputs = Object.keys(result.metafile!.inputs).map((path) =>
    path.replaceAll("\\", "/"),
  );
  expect(inputs.some((path) => path.includes("plugin-host/src/runtime"))).toBe(
    true,
  );
  expect(
    inputs.filter((path) =>
      /(?:^|\/)(?:agent-host|kernel|default-agent)\//.test(path),
    ),
  ).toEqual([]);
});

it("manages lifecycle and exposes service diagnostics with no Agent extension installed", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "",
  );
  const contract = { contract: "test.diagnostics", apiVersion: 1 };
  runtime.add({
    manifest: {
      declarations: {},
      apiVersion: 1,
      id: "test.empty",
      name: "Diagnostics",
      version: "1.0.0",
      main: "index.cjs",
      permissions: [],
      provides: { "test.empty.status": contract },
    },
    load: async () => ({
      activate: async () => ({
        services: {
          "test.empty.status": {
            ...contract,
            methods: { read: { call: async () => ({ healthy: true }) } },
          },
        },
      }),
    }),
  });
  try {
    await runtime.reconcile(new Set(["test.empty"]));
    expect(runtime.list()[0]).toMatchObject({
      state: "active",
      tools: [],
      skills: [],
    });
    const handle = runtime.services.hostHandle(
      { provider: "test.empty", service: "test.empty.status" },
      contract,
    );
    await expect(handle.call("read", null)).resolves.toEqual({ healthy: true });
    expect(() =>
      runtime.services.hostHandle(
        { provider: "missing", service: "missing.status" },
        contract,
      ),
    ).toThrow("Missing service");
    await runtime.reconcile(new Set());
    await expect(handle.call("read", null)).rejects.toThrow("unavailable");
    expect(runtime.list()[0]?.state).toBe("inactive");
    await runtime.remove("test.empty");
    expect(runtime.list()).toEqual([]);
  } finally {
    await runtime.close();
  }
});

it("diagnoses domain contributions when their host adapter is absent", async () => {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "",
  );
  runtime.add({
    manifest: {
      declarations: {},
      apiVersion: 1,
      id: "test.domain",
      name: "Domain",
      version: "1.0.0",
      main: "index.cjs",
      permissions: [],
    },
    load: async () => ({ activate: async () => ({ tools: [] }) }),
  });
  await runtime.reconcile(new Set(["test.domain"]));
  expect(runtime.list()[0]).toMatchObject({
    state: "error",
    error: expect.stringContaining("host extension required: tools"),
  });
  await runtime.close();
});
