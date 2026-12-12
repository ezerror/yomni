import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import { definePlugin, type PluginModule } from "@yomni/plugin-sdk";
import { declaredTools } from "@yomni/plugin-sdk/agent";
import manifest from "../yomni-manifest.json";
import { ComputerService } from "./service";
import { composerSourceContributions } from "@yomni/plugin-sdk/composer-source";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";
import type { PluginContext } from "@yomni/contracts";
import { GLOBAL_SHORTCUT_PERMISSION } from "@yomni/plugin-sdk/global-shortcuts";
import { shortcutCommand, snapshotShortcut } from "./snapshot-shortcut";
import {
  snapshotPanel,
  snapshotPermissions,
  windowSnapshots,
} from "./window-snapshot";

let service: ComputerService | undefined;
const activateContributions: PluginModule<
  PluginContext & Pick<DesktopPluginCapabilities, "panels">
>["activate"] = async (host) => {
  const runtime = new ComputerService(host);
  const snapshots = windowSnapshots(runtime, host);
  const shortcut = snapshotShortcut(host, snapshots);
  service = runtime;
  const registered = await definePlugin((yomni) => {
    for (const declaration of manifest.declarations.provides.commands)
      yomni.command.register({
        ...declaration,
        visibility: declaration.visibility as "public" | "private",
        async run(input, execution) {
          const context = execution.context;
          context.signal.throwIfAborted();
          const operation = declaration.id.slice("yomni.computer-use.".length);
          if (declaration.id === shortcutCommand)
            return shortcut.configure(input, context);
          if (operation === "snapshot-windows") return snapshots.list(context);
          if (operation === "snapshot-capture")
            return snapshots.capture(input, context);
          if (operation === "status") return runtime.status(context);
          if (operation === "install") return runtime.install(context);
          if (operation === "stop") {
            shortcut.forget();
            return runtime.stop();
          }
          if (operation === "resume") return runtime.resume();
          return runtime.execute(
            operation as "tools" | "observe" | "action" | "release",
            input,
            context,
          );
        },
      });
  }).activate(host);
  return {
    ...registered,
    slotContributions: manifest.declarations.consumes.slots,
    composer: [
      {
        id: "yomni.computer-use.snapshot",
        title: "Window snapshot",
        aliases: ["snapshot"],
        kind: "command",
        requiredPermissions: [],
        async execute(request, context) {
          if (!host.panels)
            throw new Error("Open a conversation to take a snapshot.");
          await host.panels.open(snapshotPanel, undefined, context);
          return request.query
            ? [{ type: "insertText", text: request.query }]
            : [];
        },
      },
    ],
    renderers: [
      {
        id: snapshotPanel,
        scope: "conversation",
        restoreVersion: 1,
        frontend: "snapshot",
        requiredPermissions: [
          ...snapshotPermissions,
          ...(shortcut.available() ? [GLOBAL_SHORTCUT_PERMISSION] : []),
        ],
        commands: [
          "yomni.computer-use.snapshot-windows",
          "yomni.computer-use.snapshot-capture",
          ...(shortcut.available() ? [shortcutCommand] : []),
        ],
        commandLimits: { timeoutMs: 90000 },
        async render(request, context) {
          return {
            title: request.locale.startsWith("zh")
              ? "窗口快照"
              : "Window snapshot",
            children: [],
            data: { shortcut: shortcut.state(context) },
          };
        },
      },
    ],
    sessionDeleted: (event) => {
      shortcut.forget(event.projectId, event.sessionId);
      return runtime.forget(event.projectId, event.sessionId);
    },
    settings: {
      timeoutMs: 120000,
      commands: [
        "yomni.computer-use.status",
        "yomni.computer-use.install",
        "yomni.computer-use.stop",
        "yomni.computer-use.resume",
      ],
    },
    tools: declaredTools(manifest).map((definition) => ({
      definition,
      async prepare(input) {
        return { input, preview: input, executionTimeoutMs: 180000 };
      },
      async execute(input, context) {
        if (!host.command)
          throw new Error("Host command dispatcher unavailable");
        return host
          .command(context)
          .execute(
            "yomni.computer-use." + definition.id.slice("computer_".length),
            input,
          );
      },
    })),
  };
};
export const deactivate: PluginModule["deactivate"] = async () => {
  const current = service;
  service = undefined;
  await current?.dispose();
};

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(
      host,
      composerSourceContributions(
        host,
        (await activateContributions(host)) ?? {},
      ),
    ),
  );
