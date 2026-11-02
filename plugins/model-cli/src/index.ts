import type {
  PluginModule,
  PluginPermissionDefinition,
} from "@anypal/contracts/plugin";
import {
  MODEL_CLI_CATALOG_CONTRACT,
  MODEL_CLI_OPERATIONS_CONTRACT,
  MODEL_CLI_RUNTIME_CONTRACT,
  MODEL_CONNECTION_TASKS_CONTRACT,
} from "@anypal/contracts/model-cli";
import manifest from "../pal-manifest.json";
import { ModelCliOwner } from "./owner";

export const activate: PluginModule["activate"] = async (host) => {
  const owner = new ModelCliOwner(host);
  host.lifetime.defer(() => owner.close());
  await owner.publish();
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      [`${host.pluginId}.catalog`]: {
        ...MODEL_CLI_CATALOG_CONTRACT,
        methods: Object.fromEntries(
          ["adapters", "discover", "list", "profiles", "modelOptions"].map(
            (method) => [
              method,
              {
                requiredPermissions: ["pal.model-cli.read"],
                call: (
                  input: unknown,
                  context: import("@anypal/contracts/plugin").ServiceCallContext,
                ) => owner.catalog(method, input, context),
              },
            ],
          ),
        ),
      },
      [`${host.pluginId}.operations`]: {
        ...MODEL_CLI_OPERATIONS_CONTRACT,
        methods: Object.fromEntries(
          ["save", "inspect", "login", "logout", "cancelLogin", "remove"].map(
            (method) => [
              method,
              {
                requiredPermissions: ["pal.model-cli.write"],
                call: (
                  input: unknown,
                  context: import("@anypal/contracts/plugin").ServiceCallContext,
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
            requiredPermissions: ["pal.models.generate", "pal.process.spawn"],
            call: async () => {
              throw new Error("Use the native CLI event stream");
            },
            stream: (input, context) => owner.run(input, context),
          },
        },
      },
      [`${host.pluginId}.image-tasks`]: {
        ...MODEL_CONNECTION_TASKS_CONTRACT,
        methods: {
          list: {
            requiredPermissions: ["pal.models.generate"],
            call: (_input, context) => owner.taskList(context),
          },
          run: {
            requiredPermissions: ["pal.models.generate", "pal.process.spawn"],
            call: (input, context) => owner.task(input, context),
          },
        },
      },
    },
  };
};
