import { join } from "node:path";
import { z } from "zod";
import type {
  PluginModule,
  PluginServiceMethod,
  PluginPermissionDefinition,
  ServiceCallContext,
  TaskHandle,
} from "@yomni/contracts/plugin";
import type { PluginKindDefinition, PluginSlotDefinition } from "@yomni/contracts";
import { requiredHostCapabilities } from "@yomni/contracts";
import {
  APP_UPDATE_QUERY_CONTRACT,
  APP_UPDATE_OPERATIONS_CONTRACT,
  type AppUpdateState,
} from "@yomni/contracts/updates";
import type { PlatformApplicationInfo } from "@yomni/contracts/platform-window";
import type { PluginCatalogSnapshot } from "@yomni/contracts/plugin-catalog";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { runExecutionClient } from "@yomni/plugin-sdk/run-execution";
import { AppUpdateService } from "./update-service";
import {
  installedWindowsApplication,
  prepareWindowsUpdate,
} from "./windows-installer";
import manifest from "../yomni-manifest.json";

const empty = z.object({}).strict();
const READ = "yomni.updates.read",
  MANAGE = "yomni.updates.manage";

/** This owner constructs update policy and downloads. The platform only reports native facts and exits. */
export const activate: PluginModule["activate"] = async (host) => {
  const application = host.services!.application!;
  const info = (await application.call("info", {})) as PlatformApplicationInfo;
  const directory = join(host.storagePath, "downloads");
  const listeners = new Set<(state: AppUpdateState) => void>();
  const runs = () =>
    host.services?.runs
      ? runExecutionClient({
          query: host.services.runs,
          ...(host.services.runManagement
            ? { management: host.services.runManagement }
            : {}),
        })
      : undefined;
  const service = new AppUpdateService({
    signal: host.signal,
    currentVersion: info.version,
    directory,
    automatic:
      info.packaged && info.platform === "win32" && info.arch === "x64",
    canInstall: await installedWindowsApplication(
      info.packaged,
      info.executable,
    ),
    request: fetch,
    busy: async () => (await runs()?.hasUnsettledWork()) ?? false,
    warnings: async (release) => {
      const handle = host.services?.plugins;
      if (!handle) return [];
      const catalog = (await handle.call("list", {})) as PluginCatalogSnapshot;
      return catalog.plugins.flatMap((plugin) => {
        if (!plugin.effectiveEnabled && plugin.state !== "active") return [];
        if (
          plugin.origin === "bundled" &&
          release.bundledPlugins.some((item) => item.id === plugin.manifest.id)
        )
          return [];
        return Object.entries(requiredHostCapabilities(plugin.manifest))
          .filter(
            ([capability, version]) =>
              (release.capabilities[capability] ?? 0) < version,
          )
          .map(([capability]) => `${plugin.manifest.id}: ${capability}`);
      });
    },
    install: async (installer, asset) => {
      const current = runs();
      const suspension = current ? await current.suspendForUpdate() : undefined;
      try {
        if (await current?.hasUnsettledWork())
          throw new Error("Finish running tasks before restarting");
        await prepareWindowsUpdate(
          directory,
          installer,
          asset,
          service.snapshot().release!.version,
          info.executable,
        );
        await application.call("quit", {});
      } catch (error) {
        if (current && suspension) await current.resumeAfterUpdate(suspension);
        throw error;
      }
    },
  });
  const changed = service.onChanged((state) => {
    for (const emit of listeners) emit(state);
  });
  let download: TaskHandle<void> | undefined;
  host.lifetime.defer(async () => {
    changed();
    service.stop();
    await download?.cancel().catch(() => {});
    await download?.result().catch(() => {});
    await service.close();
    listeners.clear();
  });
  await service.initialize();
  service.start();
  const method = (
    permission: string,
    readOnly: boolean,
    call: (context: ServiceCallContext) => Promise<unknown>,
    timeoutMs = 5000,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    timeoutMs,
    call: async (input, context) => {
      empty.parse(input);
      assertServiceCallPermissions(context, [permission], { readOnly });
      return call(context);
    },
  });
  return {
    kinds: manifest.declarations.provides.kinds as PluginKindDefinition[],
    slots: manifest.declarations.provides.slots as PluginSlotDefinition[],
    slotContributions: manifest.declarations.consumes.slots as import("@yomni/contracts").PluginSlotContribution[],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      "yomni.updates.query": {
        ...APP_UPDATE_QUERY_CONTRACT,
        methods: {
          snapshot: method(READ, true, async () => service.snapshot()),
        },
        events: {
          changed: {
            requiredPermissions: [READ],
            subscribe: (emit, context) => {
              assertServiceCallPermissions(context, [READ], { readOnly: true });
              listeners.add(emit);
              return () => {
                listeners.delete(emit);
              };
            },
          },
        },
      },
      "yomni.updates.operations": {
        ...APP_UPDATE_OPERATIONS_CONTRACT,
        methods: {
          check: method(MANAGE, true, async () => service.check(), 30_000),
          download: method(MANAGE, false, async () => {
            if (["downloading", "verifying"].includes(service.snapshot().phase))
              return;
            if (!host.tasks)
              throw new Error("Background tasks are unavailable");
            const task = host.tasks.start({
              title: "Download application update",
              scope: "plugin",
              run: async ({ signal, update }) => {
                const cancel = () => service.cancel();
                signal.addEventListener("abort", cancel, { once: true });
                const stop = service.onChanged((state) =>
                  update({
                    completed: state.received,
                    ...(state.total ? { total: state.total } : {}),
                    unit: "bytes",
                  }),
                );
                try {
                  signal.throwIfAborted();
                  await service.download();
                  await service.settled();
                  if (service.snapshot().phase === "error")
                    throw new Error(
                      service.snapshot().error ?? "Download failed",
                    );
                } finally {
                  stop();
                  signal.removeEventListener("abort", cancel);
                }
              },
            });
            download = task;
            void task.result().catch(() => {});
          }),
          cancel: method(MANAGE, false, async () => {
            service.cancel();
            await download?.cancel();
          }),
          install: method(MANAGE, false, async () => service.install(), 60_000),
        },
      },
    },
  };
};
