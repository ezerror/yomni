import { expect, it } from "vitest";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import type {
  PluginContext,
  ServiceHandle,
  ToolContext,
} from "@yomni/contracts";

async function fixture() {
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "storage",
  );
  const permissions = ["yomni.fs.read", "yomni.fs.write"] as const;
  const contract = {
    contract: "example.operations",
    apiVersion: 1,
    transport: "reference" as const,
  };
  const context: ToolContext = {
    projectId: "p",
    sessionId: "s",
    runId: "run",
    workspacePath: "/workspace",
    signal: new AbortController().signal,
  };
  let api!: ServiceHandle;
  let provider!: PluginContext;
  let late!: () => Promise<unknown>;
  const commands = permissions.map((permission, index) => ({
    id: `example.provider.${index ? "write" : "read"}`,
    title: index ? "Write" : "Read",
    readOnly: !index,
    requiredPermissions: [permission],
    inputSchema: { type: "object" },
  }));
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.provider",
      name: "Provider",
      apiVersion: 1,
      version: "1",
      main: "embedded",
      permissions,
      provides: { "example.provider.api": contract },
      declarations: { provides: { commands } },
    }),
    load: async () => ({
      activate: async (host) => {
        provider = host;
        return {
          commands: commands.map((command) => ({
            ...command,
            run: async () => command.title,
          })),
          services: {
            "example.provider.api": {
              ...contract,
              methods: {
                execute: {
                  call: async (raw, invocation) => {
                    const input = raw as {
                      target: string;
                      write?: boolean;
                      forgedScope?: boolean;
                    };
                    const selected = {
                      ...context,
                      ...(input.forgedScope ? { projectId: "other" } : {}),
                      signal: invocation.signal,
                    };
                    return host.withCallPolicy!(
                      {
                        permissionBudget: [
                          input.write ? "yomni.fs.write" : "yomni.fs.read",
                        ],
                        readOnly: false,
                      },
                      async () => {
                        await Promise.resolve();
                        return host.command!(selected).execute(
                          input.target,
                          {},
                        );
                      },
                    );
                  },
                },
                capture: {
                  call: async (_input, invocation) => {
                    const command = host.command!({
                      ...context,
                      signal: invocation.signal,
                    });
                    late = () => command.execute(commands[0]!.id, {});
                    return true;
                  },
                },
              },
            },
          },
        };
      },
    }),
  });
  const outer = {
    id: "example.consumer.read",
    title: "Read service",
    readOnly: true,
    requiredPermissions: permissions,
    inputSchema: { type: "object" },
  };
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.consumer",
      name: "Consumer",
      apiVersion: 1,
      version: "1",
      main: "embedded",
      permissions,
      consumes: { api: { ...contract, autoBind: true } },
      declarations: { provides: { commands: [outer] } },
    }),
    load: async () => ({
      activate: async (host) => {
        api = host.services!.api!;
        return {
          commands: [
            {
              ...outer,
              run: async () =>
                api.call(
                  "execute",
                  { target: commands[1]!.id, write: true },
                  context,
                ),
            },
          ],
        };
      },
    }),
  });
  await runtime.reconcile(new Set(["example.provider", "example.consumer"]));
  return {
    runtime,
    api,
    context,
    provider,
    late: () => late(),
    read: commands[0]!.id,
    write: commands[1]!.id,
    outer,
  };
}

it("dispatches a service provider's declared commands and only narrows its operation budget", async () => {
  const host = await fixture();
  try {
    expect(
      await host.api.call("execute", { target: host.read }, host.context),
    ).toBe("Read");
    await expect(
      host.api.call(
        "execute",
        { target: host.write, permissionBudget: ["yomni.fs.write"] },
        host.context,
      ),
    ).rejects.toThrow("exceeds caller permissions");
    expect(
      await host.api.call(
        "execute",
        { target: host.write, write: true },
        host.context,
      ),
    ).toBe("Write");
    await expect(
      host.api.call(
        "execute",
        { target: host.read, forgedScope: true },
        host.context,
      ),
    ).rejects.toThrow("scope does not match");
    expect(() => host.provider.command!(host.context)).toThrow(
      "invoking operation",
    );
  } finally {
    await host.runtime.close();
  }
});

it("retains a real caller's read-only policy across service calls even when the provider asks to clear it", async () => {
  const host = await fixture();
  try {
    await expect(
      host.runtime.commands.executeBound(
        "example.consumer",
        host.outer.id,
        {},
        host.context,
        { id: "ui", sessionId: "s", locale: "en" },
        [host.outer.id],
      ),
    ).rejects.toThrow("Read-only");
  } finally {
    await host.runtime.close();
  }
});

it("does not let a captured command client outlive the service request that admitted it", async () => {
  const host = await fixture();
  try {
    await host.api.call("capture", {}, host.context);
    await expect(host.late()).rejects.toThrow("Service channel closed");
  } finally {
    await host.runtime.close();
  }
});
