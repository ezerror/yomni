import type {
  PluginModule,
  PluginPermissionDefinition,
} from "@yomni/contracts/plugin";
import { AGENT_RUNTIME_CONTRACT, type AgentRunInvocation } from "@yomni/contracts";
import {
  MODEL_CLI_CATALOG_CONTRACT,
  MODEL_CLI_OPERATIONS_CONTRACT,
  MODEL_CLI_RUNTIME_CONTRACT,
  MODEL_CLI_TERMINAL_LAUNCH_CONTRACT,
  MODEL_CONNECTION_TASKS_CONTRACT,
} from "@yomni/contracts/model-cli";
import manifest from "../yomni-manifest.json";
import { ModelCliOwner } from "./owner";
import { apiHarnessServices } from "./api-harness";
import { HandoffFiles } from "./protocols/handoff-files";
import { piContributions } from "./pi";
import { PiOwner } from "./pi/owner";
import { piStoragePath } from "./pi/storage";
import { piTerminalService } from "./pi/identity";
import { join } from "node:path";
import { workspaceServices } from "@yomni/plugin-sdk/workspace-services";
import {
  RESOURCE_PROCESS_INVENTORY_CONTRACT,
  RESOURCE_PROCESS_INVENTORY_READ,
} from "@yomni/contracts/resource-usage";

export const activate: PluginModule["activate"] = async (host) => {
  workspaceServices(host);
  const owner = new ModelCliOwner(host);
  const pi = piContributions(host, new PiOwner(
    host,
    (signal) => owner.findManagedTerminalExecutable("pi", signal),
    await piStoragePath(host.storagePath),
  ));
  owner.registerTerminalProvider(piTerminalService, pi.services[piTerminalService].methods.prepare.call);
  host.lifetime.defer(() => owner.close());
  await HandoffFiles.cleanAbandoned(join(host.storagePath, "handoffs"));
  await owner.publish();
  owner.startDiscovery();
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      ...pi.services,
      ...apiHarnessServices(host, owner),
      [`${host.pluginId}.terminal-launch`]: {
        ...MODEL_CLI_TERMINAL_LAUNCH_CONTRACT,
        methods: {
          redeem: {
            requiredPermissions: ["yomni.model-cli.read", "yomni.process.spawn"],
            call: (input, context) => owner.terminalLaunch(input, context),
          },
        },
      },
      [`${host.pluginId}.resource-processes`]: {
        ...RESOURCE_PROCESS_INVENTORY_CONTRACT,
        methods: {
          list: {
            requiredPermissions: [RESOURCE_PROCESS_INVENTORY_READ],
            call: async () => owner.resourceProcesses(),
          },
        },
      },
      [`${host.pluginId}.catalog`]: {
        ...MODEL_CLI_CATALOG_CONTRACT,
        events: {
          discoveryChanged: {
            requiredPermissions: ["yomni.model-cli.read"],
            subscribe: (emit) => owner.onDiscoveryChanged(emit),
          },
        },
        methods: Object.fromEntries(
          ["adapters", "discover", "list", "profiles", "modelOptions", "checkVersion", "launchCatalog", "resolveLaunch", "resolveTerminalLaunch"].map(
            (method) => [
              method,
              {
                requiredPermissions: method === "resolveTerminalLaunch"
                  ? ["yomni.model-cli.read", "yomni.process.spawn"]
                  : ["yomni.model-cli.read"],
                call: (
                  input: unknown,
                  context: import("@yomni/contracts/plugin").ServiceCallContext,
                ) => owner.catalog(method, input, context),
              },
            ],
          ),
        ),
      },
      [`${host.pluginId}.operations`]: {
        ...MODEL_CLI_OPERATIONS_CONTRACT,
        methods: Object.fromEntries(
          ["save", "inspect", "login", "logout", "cancelLogin", "remove", "redeemResetCredit", "upgrade", "saveLaunchPreferences", "installAgent"].map(
            (method) => [
              method,
              {
                requiredPermissions: ["yomni.model-cli.write"],
                ...(method === "upgrade" ? { timeoutMs: 195_000 } : {}),
                ...(method === "installAgent" ? { timeoutMs: 240_000 } : {}),
                ...(method === "redeemResetCredit" ? { timeoutMs: 65_000 } : {}),
                call: (
                  input: unknown,
                  context: import("@yomni/contracts/plugin").ServiceCallContext,
                ) => owner.mutate(method, input, context),
              },
            ],
          ),
        ),
      },
      [`${host.pluginId}.runtime`]: {
        ...MODEL_CLI_RUNTIME_CONTRACT,
        methods: {
          run: {
            requiredPermissions: [
              "yomni.models.generate",
              "yomni.process.spawn",
            ],
            call: async () => {
              throw new Error("Use the native CLI event stream");
            },
            stream: (input, context) => owner.run(input, context),
          },
        },
      },
      [`${host.pluginId}.native-runtime`]: {
        ...AGENT_RUNTIME_CONTRACT,
        methods: {
          run: {
            timeoutMs: 0,
            requiredPermissions: ["yomni.models.generate", "yomni.process.spawn"],
            call: async () => {
              throw new Error("Use the native CLI event stream");
            },
            stream: (input, context) => owner.runNative(input as AgentRunInvocation, context),
          },
        },
      },
      [`${host.pluginId}.image-tasks`]: {
        ...MODEL_CONNECTION_TASKS_CONTRACT,
        methods: {
          list: {
            requiredPermissions: ["yomni.models.generate"],
            call: (_input, context) => owner.taskList(context),
          },
          run: {
            requiredPermissions: [
              "yomni.models.generate",
              "yomni.process.spawn",
            ],
            call: (input, context) => owner.task(input, context),
          },
        },
      },
    },
  };
};
