import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { ConnectionService } from "../src/connection-service";
import { ConnectionStore } from "../src/connection-store";
import { CodexAdapter } from "../src/adapters/codex-adapter";
import type { AgentRpc } from "../src/transport/stdio-rpc";

it("separates CLI account ownership, persists model capabilities and isolates managed homes", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-connections-unit-"));
  const homes: (string | undefined)[] = [];
  const methods: string[] = [];
  const adapter = {
    id: "codex",
    connect: async (_: unknown, home?: string): Promise<AgentRpc> => {
      homes.push(home);
      return {
        request: async <T>(method: string) => {
          methods.push(method);
          if (method === "account/read")
            return {
              account: {
                type: "chatgpt",
                email: "fixture@example.test",
                planType: "pro",
              },
              requiresOpenaiAuth: true,
            } as T;
          if (method === "model/list")
            return {
              data: [
                {
                  model: "fixture",
                  displayName: "Fixture",
                  serviceTiers: [{ id: "priority", name: "Fast" }],
                  supportedReasoningEfforts: [
                    { reasoningEffort: "low" },
                    { reasoningEffort: "high" },
                  ],
                },
              ],
              nextCursor: null,
            } as T;
          return {} as T;
        },
        notify() {},
        reply() {},
        reject() {},
        subscribe: () => () => {},
        close() {},
      };
    },
  };
  try {
    const store = new ConnectionStore(root);
    const service = new ConnectionService(store, async () => {}, [
      new CodexAdapter(root, async () => {}, adapter.connect),
    ]);
    const cli = await store.save({
      name: "Local",
      adapterId: "codex",
      executable: "codex",
      authentication: "cli",
      models: ["fixture"],
      enabled: true,
    });
    const inspection = await service.inspect(cli.id);
    expect(inspection.account.plan).toBe("pro");
    expect(inspection.account.product).toBe("ChatGPT");
    await service.save({
      ...cli,
      subscription: {
        enabled: true,
        models: [],
        defaultHarness: "example.runtime",
        modelConfigurations: {
          fixture: {
            alias: "My fixture",
            supportsImages: false,
            defaultReasoningEffort: "high",
          },
        },
        modelBudgets: { fixture: { maxOutputTokens: 321 } },
      },
    });
    const subscription = (await service.subscriptionProfiles())[0]!;
    expect(subscription.models).toEqual([]);
    expect(subscription.availableModels).toEqual(["fixture"]);
    expect(subscription.defaultHarness).toBe("example.runtime");
    expect(subscription.modelConfigurations?.fixture).toMatchObject({
      alias: "My fixture",
      supportsImages: false,
      defaultReasoningEffort: "high",
    });
    expect(subscription.modelBudgets?.fixture?.maxOutputTokens).toBe(321);
    expect(homes[0]).toBeUndefined();
    await expect(service.logout(cli.id)).rejects.toThrow("externally");
    expect(methods).not.toContain("account/logout");
    const managed = await store.save({
      ...cli,
      id: undefined,
      name: "Managed",
      authentication: "isolated-cli",
    });
    await service.inspect(managed.id);
    expect(homes[1]).toBe(join(root, "cli-homes", managed.id));
    await service.logout(managed.id);
    expect(methods).toContain("account/logout");
    const reopened = new ConnectionService(
      new ConnectionStore(root),
      async () => {},
      [new CodexAdapter(root, async () => {}, adapter.connect)],
    );
    const profiles = await reopened.profiles();
    expect(profiles[0]?.modelConfigurations?.fixture?.reasoningEfforts).toEqual(
      ["low", "high"],
    );
    expect(profiles[0]?.modelConfigurations?.fixture?.supportsFastMode).toBe(
      true,
    );
    expect(JSON.stringify(profiles)).not.toContain("accessToken");
    await expect(
      store.save({ ...cli, authentication: "isolated-cli" }),
    ).rejects.toThrow("ownership");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
