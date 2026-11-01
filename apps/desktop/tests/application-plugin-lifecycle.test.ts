import { expect, it, vi } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@anypal/plugin-host";
import type { ServiceHandle } from "@anypal/contracts";
import { ExecutionResources } from "../src/main/services/execution-resources";

it("runs without projects and releases A without restarting the shared provider or cancelling B and application calls", async () => {
  let workspaces = [
    { id: "a", path: "/a" },
    { id: "b", path: "/b" },
  ];
  const resources = new ExecutionResources(() => workspaces);
  const activate = vi.fn(),
    deactivate = vi.fn();
  const pending = new Map<
    string,
    { signal: AbortSignal; finish(value: string): void }
  >();
  const contract = { contract: "example.records", apiVersion: 1 };
  const runtime = new PluginRuntime(
    [{ executionSignal: (context) => resources.signal(context) }],
    () => true,
    async () => "storage",
  );
  let handle!: ServiceHandle;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.provider",
      name: "Provider",
      apiVersion: 1,
      version: "1",
      main: "embedded",
      permissions: [],
      declarations: {},
      provides: { "example.provider.records": contract },
    }),
    load: async () => ({
      activate: async () => {
        activate();
        return {
          services: {
            "example.provider.records": {
              ...contract,
              methods: {
                wait: {
                  call: async (input, context) =>
                    new Promise<string>((finish) => {
                      pending.set(String(input), {
                        signal: context.signal,
                        finish,
                      });
                    }),
                },
              },
            },
          },
        };
      },
      deactivate: async () => {
        deactivate();
      },
    }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.consumer",
      name: "Consumer",
      apiVersion: 1,
      version: "1",
      main: "embedded",
      permissions: [],
      declarations: {},
      consumes: { records: contract },
    }),
    load: async () => ({
      activate: async (context) => {
        handle = context.services!.records!;
      },
    }),
  });
  const wanted = new Set(["example.provider", "example.consumer"]);
  const bindings = {
    "example.consumer": {
      records: {
        provider: "example.provider",
        service: "example.provider.records",
      },
    },
  };
  try {
    await runtime.reconcile(wanted, bindings);
    const a = handle.call("wait", "a", { projectId: "a" });
    const rejectedA = expect(a).rejects.toThrow("EXECUTION_RESOURCE_REMOVED");
    const b = handle.call("wait", "b", { projectId: "b" });
    const application = handle.call("wait", "application");
    workspaces = workspaces.filter((item) => item.id !== "a");
    await resources.refresh();
    await runtime.reconcile(wanted, bindings);
    await rejectedA;
    expect(pending.get("a")!.signal.aborted).toBe(true);
    expect(pending.get("b")!.signal.aborted).toBe(false);
    expect(pending.get("application")!.signal.aborted).toBe(false);
    expect(activate).toHaveBeenCalledOnce();
    expect(deactivate).not.toHaveBeenCalled();
    pending.get("b")!.finish("B continues");
    pending.get("application")!.finish("Application continues");
    expect(await b).toBe("B continues");
    expect(await application).toBe("Application continues");
    // No business catalog is required to keep either plugin active.
    workspaces = [];
    await resources.refresh();
    await runtime.reconcile(wanted, bindings);
    const noProject = handle.call("wait", "no-project");
    pending.get("no-project")!.finish("Ready");
    expect(await noProject).toBe("Ready");
    expect(activate).toHaveBeenCalledOnce();
  } finally {
    await runtime.close();
    await resources.close();
  }
  expect(deactivate).toHaveBeenCalledOnce();
});
