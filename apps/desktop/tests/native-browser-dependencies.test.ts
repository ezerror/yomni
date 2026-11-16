import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  dependencyImpact,
  parsePluginManifest,
  type PluginSource,
} from "@yomni/plugin-host";
import type {
  PluginContext,
  PluginPermissionDefinition,
  ToolContext,
  ToolDefinition,
} from "@yomni/contracts";
import type { DesktopPluginCapabilities } from "@yomni/contracts/desktop-entry";
import {
  AGENT_TOOLS_CATALOG_CONTRACT,
  AGENT_TOOLS_EXECUTION_CONTRACT,
  AGENT_TOOLS_MANAGEMENT_CONTRACT,
} from "@yomni/contracts/agent-tools";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { toolProviderContributions } from "../../../packages/plugin-sdk/src/tool-provider";
import { builtOwnerSource } from "../../../tools/test-fixtures/agent-tools-runtime";
import { PluginService } from "../src/main/plugins/plugin-service";
import {
  desktopDataSource,
  DESKTOP_DATA_OWNER,
} from "../src/main/plugins/embedded/desktop-data";
import {
  nativeBrowserSource,
  NATIVE_BROWSER_OWNER,
} from "../src/main/platform/native-browser-source";

const consumerId = "example.web-consumer";
const inspectorId = "example.tools-client";
const operationService = `${consumerId}.operations`;
const definition: ToolDefinition = {
  id: "inspect_native_page",
  title: "Inspect a native page",
  description: "Read the fixture's native page list",
  inputSchema: { type: "object", additionalProperties: false },
  requiredPermissions: ["yomni.browser.control"],
  loadingMode: "resident",
};

/** Ordinary declared providers keep this test independent of conversation business storage. */
function conversationProvider(): PluginSource {
  const permissions: PluginPermissionDefinition[] =
    desktopDataSource.manifest.permissions.map((id) => ({
      id,
      title: id,
      description: id,
      scope: "global",
    }));
  const provides = Object.fromEntries(
    Object.entries(desktopDataSource.manifest.consumes!).map(
      ([alias, requirement]) => [
        `example.conversation-provider.${alias}`,
        {
          contract: requirement.contract,
          apiVersion: requirement.apiVersion,
          transport: requirement.transport ?? "clone",
        },
      ],
    ),
  );
  return {
    manifest: parsePluginManifest({
      id: "example.conversation-provider",
      name: "Conversation fixture",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [],
      declarations: { provides: { permissions } },
      provides,
    }),
    load: async () => ({
      activate: async () => ({
        permissions,
        services: Object.fromEntries(
          Object.entries(provides).map(([id, offer]) => [
            id,
            {
              ...offer,
              methods: { get: { call: async () => null } },
            },
          ]),
        ),
      }),
    }),
  };
}

async function fixture(disabled: boolean) {
  const root = await mkdtemp(
    join(tmpdir(), "yomni-native-browser-dependencies-"),
  );
  const globalComposition = join(root, "profile/data/settings/config.yml");
  await mkdir(dirname(globalComposition), { recursive: true });
  await writeFile(
    globalComposition,
    `version: 1\nprofiles:\n  default:\n    plugins:\n      ${DESKTOP_DATA_OWNER}: { enabled: ${!disabled} }\n`,
  );
  const activations: PluginContext[] = [];
  const waitedGenerations: number[] = [];
  let waiting: AbortSignal | undefined;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const consumer: PluginSource = {
    manifest: parsePluginManifest({
      id: consumerId,
      name: "Native capability consumer",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.browser.control"],
      declarations: {},
      tools: [definition],
      provides: {
        [`${consumerId}.tools`]: {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
        },
        [operationService]: {
          contract: "example.native.operations",
          apiVersion: 1,
        },
      },
      consumes: {
        toolAuthorizations: {
          contract: "yomni.tools.authorizations",
          apiVersion: 1,
          transport: "reference",
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        activations.push(host);
        const generation = activations.length;
        return toolProviderContributions(host, {
          tools: [
            {
              definition,
              execute: async (_input, context) => ({
                generation,
                pages: await (
                  host as PluginContext & DesktopPluginCapabilities
                ).webPages!.execute({ type: "list" }, context),
              }),
            },
          ],
          services: {
            [operationService]: {
              contract: "example.native.operations",
              apiVersion: 1,
              methods: {
                generation: { call: async () => generation },
                wait: {
                  call: async (_input, context) =>
                    new Promise<never>((_resolve, reject) => {
                      const abort = () => reject(context.signal.reason);
                      context.signal.addEventListener("abort", abort, {
                        once: true,
                      });
                      waitedGenerations.push(generation);
                      waiting = context.signal;
                      markStarted();
                      if (context.signal.aborted) abort();
                    }),
                },
              },
            },
          },
        });
      },
    }),
  };
  let inspector!: PluginContext;
  const toolsClient: PluginSource = {
    manifest: parsePluginManifest({
      id: inspectorId,
      name: "Tools client",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: [
        "yomni.agent-tools.read",
        "yomni.agent-tools.execute",
        "yomni.agent-tools.manage",
      ],
      consumes: {
        catalog: { ...AGENT_TOOLS_CATALOG_CONTRACT, autoBind: true },
        execution: { ...AGENT_TOOLS_EXECUTION_CONTRACT, autoBind: true },
        management: { ...AGENT_TOOLS_MANAGEMENT_CONTRACT, autoBind: true },
        operations: {
          contract: "example.native.operations",
          apiVersion: 1,
          optional: true,
          autoBind: true,
          bindingMode: "dynamic",
        },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        inspector = host;
        return {};
      },
    }),
  };
  const sources = [
    conversationProvider(),
    desktopDataSource,
    nativeBrowserSource(),
    consumer,
    builtOwnerSource("agent-tools"),
    toolsClient,
  ];
  // Use PluginService's trusted-source/default/global layering, not a manually reconciled runtime.
  const service = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
    [],
    {
      globalComposition,
      profileRoot: join(root, "profile"),
      embeddedSources: sources,
    },
  );
  service.webPages = async () => [];
  try {
    await service.initialize();
    const client = new AgentToolsClient({
      catalog: inspector.services!.catalog!,
      execution: inspector.services!.execution!,
      management: inspector.services!.management!,
    });
    await client.setApprovalMode("full");
    const context: ToolContext = {
      sessionId: "native-session",
      runId: "native-run",
      signal: new AbortController().signal,
    };
    return {
      service,
      client,
      context,
      activations,
      waitedGenerations,
      globalComposition,
      started,
      runtime: service["runtime"],
      waiting: () => waiting,
      async close() {
        await service.close();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await service.close();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

describe("native browser permission dependencies", () => {
  it("keeps a persisted disabled native data client blocked without advertising another consumer's tool, then restores through ordinary enablement", async () => {
    const f = await fixture(true);
    try {
      for (const id of [DESKTOP_DATA_OWNER, NATIVE_BROWSER_OWNER, consumerId]) {
        expect(f.runtime.available(id), id).toBe(false);
        expect(
          f.runtime.list().find((row) => row.manifest.id === id)?.state,
          id,
        ).not.toBe("active");
      }
      expect(f.activations).toHaveLength(0);
      const executor = await f.client.openExecutor(f.context);
      try {
        expect(executor.catalog().map((tool) => tool.id)).not.toContain(
          definition.id,
        );
      } finally {
        await executor.close();
      }
      expect(await readFile(f.globalComposition, "utf8")).toContain(
        `${DESKTOP_DATA_OWNER}: { enabled: false }`,
      );

      const plan = f.runtime.dependencyPlan();
      expect(plan.blocked.has(NATIVE_BROWSER_OWNER)).toBe(true);
      expect(plan.blocked.has(consumerId)).toBe(true);
      expect(
        plan.permissionProviders[consumerId]?.["yomni.browser.control"],
      ).toBe(NATIVE_BROWSER_OWNER);
      expect(plan.edges).toEqual(
        expect.arrayContaining([
          {
            consumer: consumerId,
            provider: NATIVE_BROWSER_OWNER,
            reason: { kind: "permission", permission: "yomni.browser.control" },
          },
          {
            consumer: NATIVE_BROWSER_OWNER,
            provider: DESKTOP_DATA_OWNER,
            reason: { kind: "dependency", version: "1.0.0" },
          },
        ]),
      );
      expect(plan.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            pluginId: NATIVE_BROWSER_OWNER,
            code: "DISABLED_PLUGIN",
          }),
        ]),
      );
      expect(
        f.service.dependents(DESKTOP_DATA_OWNER).map(({ id }) => id),
      ).toEqual(expect.arrayContaining([NATIVE_BROWSER_OWNER, consumerId]));

      await f.service.setEnabled(DESKTOP_DATA_OWNER, true);
      for (const id of [DESKTOP_DATA_OWNER, NATIVE_BROWSER_OWNER, consumerId])
        expect(f.runtime.available(id), id).toBe(true);
      const restoredContext = { ...f.context, runId: "enabled-run" };
      const restored = await f.client.openExecutor(restoredContext);
      try {
        expect(restored.catalog().map((tool) => tool.id)).toContain(
          definition.id,
        );
        expect(
          JSON.parse(
            await restored.execute(
              { id: "inspect-enabled", name: definition.id, input: {} },
              restoredContext,
            ),
          ),
        ).toEqual({ generation: 1, pages: [] });
      } finally {
        await restored.close();
      }
      await f.service.setEnabled(consumerId, false);
      expect(f.runtime.available(consumerId)).toBe(false);
      expect(
        f.service.dependents(DESKTOP_DATA_OWNER).map(({ id }) => id),
      ).toEqual(expect.arrayContaining([NATIVE_BROWSER_OWNER, consumerId]));
    } finally {
      await f.close();
    }
  });

  it("cancels the running dependent lease and keeps the old generation revoked after re-enabling", async () => {
    const f = await fixture(false);
    try {
      const oldLifetime = f.activations[0]!.lifetime.signal;
      const oldHandle = await f.service.frontendServiceHandle(
        inspectorId,
        "operations",
      );
      expect(await oldHandle.call("generation", {})).toBe(1);
      const pending = oldHandle.call("wait", {}).then(
        () => ({ rejected: false }),
        () => ({ rejected: true }),
      );
      await f.started;
      const lease = f.waiting()!;
      expect(lease.aborted).toBe(false);
      const impact = dependencyImpact(f.runtime.dependencyPlan(), [
        DESKTOP_DATA_OWNER,
      ]);
      expect(impact.reasons.get(consumerId)).toEqual([
        {
          consumer: consumerId,
          provider: NATIVE_BROWSER_OWNER,
          reason: { kind: "permission", permission: "yomni.browser.control" },
        },
        {
          consumer: NATIVE_BROWSER_OWNER,
          provider: DESKTOP_DATA_OWNER,
          reason: { kind: "dependency", version: "1.0.0" },
        },
      ]);

      await f.service.setEnabled(DESKTOP_DATA_OWNER, false);
      expect(await pending).toEqual({ rejected: true });
      expect(lease.aborted).toBe(true);
      expect(oldLifetime.aborted).toBe(true);
      expect(f.waitedGenerations).toEqual([1]);
      expect(f.runtime.available(consumerId)).toBe(false);
      const blocked = await f.client.openExecutor({
        ...f.context,
        runId: "disabled-run",
      });
      try {
        expect(blocked.catalog().map((tool) => tool.id)).not.toContain(
          definition.id,
        );
      } finally {
        await blocked.close();
      }

      await f.service.setEnabled(DESKTOP_DATA_OWNER, true);
      expect(f.runtime.available(consumerId)).toBe(true);
      expect(f.activations).toHaveLength(2);
      expect(f.activations[1]!.lifetime.signal).not.toBe(oldLifetime);
      expect(f.activations[1]!.lifetime.signal.aborted).toBe(false);
      expect(lease.aborted).toBe(true);
      expect(oldLifetime.aborted).toBe(true);
      expect(f.waitedGenerations).toEqual([1]);
      await expect(oldHandle.call("generation", {})).rejects.toThrow();
      const freshHandle = await f.service.frontendServiceHandle(
        inspectorId,
        "operations",
      );
      expect(await freshHandle.call("generation", {})).toBe(2);
    } finally {
      await f.close();
    }
  });
});
