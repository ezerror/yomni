import type { PluginSource } from "@anypal/plugin-host";
import { EXECUTOR_READ_PERMISSION } from "@anypal/contracts";
import { EXECUTOR_CATALOG_CONTRACT } from "@anypal/contracts";
import { CONVERSATION_READ, CONVERSATION_WRITE } from "@anypal/contracts";

export const APP_SHELL_OWNER = "test.project-workspace";

/** Test-only ordinary consumer of public project and conversation services. */
export function appShellSource(
  changed: (alias: string, value: unknown) => void,
): PluginSource {
  return {
    manifest: {
      apiVersion: 1,
      id: APP_SHELL_OWNER,
      name: "Project workspace",
      main: "embedded",
      version: "1.0.0",
      category: "system",

      declarations: {},
      permissions: [
        EXECUTOR_READ_PERMISSION,
        "pal.app-projects.read",
        "pal.app-projects.write",
        CONVERSATION_READ,
        CONVERSATION_WRITE,
      ],
      optionalPermissions: [EXECUTOR_READ_PERMISSION],
      consumes: {
        executors: {
          ...EXECUTOR_CATALOG_CONTRACT,
          autoBind: true,
          optional: true,
          bindingMode: "dynamic",
        },
        projects: {
          contract: "pal.projects.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        projectOperations: {
          contract: "pal.projects.operations",
          apiVersion: 1,
          autoBind: true,
        },
        conversations: {
          contract: "pal.conversations.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        conversationOperations: {
          contract: "pal.conversations.operations",
          apiVersion: 1,
          autoBind: true,
        },
      },
    },
    async load() {
      return {
        async activate(context) {
          const observe = async (alias: string) => {
            while (!context.signal.aborted) {
              try {
                const service = context.services?.[alias];
                if (!service) return;
                for await (const value of service.subscribe("changed", {
                  signal: context.signal,
                }))
                  changed(alias, value);
              } catch (error) {
                if (context.signal.aborted) return;
                if ((error as { code?: string })?.code === "TIMEOUT") continue;
                console.warn(`Workspace subscription ended: ${alias}`, error);
                return;
              }
            }
          };
          void observe("projects");
          void observe("conversations");
          return {};
        },
      };
    },
  };
}
