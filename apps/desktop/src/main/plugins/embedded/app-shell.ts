import type { PluginSource } from "@anypal/plugin-host";
import type { PluginService } from "../plugin-service";
import { EXECUTOR_READ } from "./executors";
import { EXECUTOR_CATALOG_CONTRACT } from "@anypal/contracts";
import { ASSISTANTS_CONTRACT } from "@anypal/contracts";
import { ASSISTANTS_READ, ASSISTANTS_WRITE } from "./assistants";
import {
  CONVERSATION_READ,
  CONVERSATION_WRITE,
} from "./conversation-operations";

export const APP_SHELL_OWNER = "pal.app-shell";

/** The desktop UI consumes the same declared services as an installed plugin. */
export function appShellSource(
  changed: (alias: string, value: unknown) => void,
): PluginSource {
  return {
    manifest: {
      apiVersion: 1,
      id: APP_SHELL_OWNER,
      name: "PAL workspace",
      main: "embedded",
      version: "1.0.0",
      category: "system",
      activationScope: "global",
      declarations: {},
      permissions: [
        ASSISTANTS_READ,
        ASSISTANTS_WRITE,
        EXECUTOR_READ,
        "pal.app-projects.read",
        "pal.app-projects.write",
        CONVERSATION_READ,
        CONVERSATION_WRITE,
      ],
      consumes: {
        assistants: { ...ASSISTANTS_CONTRACT, autoBind: true },
        executors: { ...EXECUTOR_CATALOG_CONTRACT, autoBind: true },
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
          void observe("assistants");
          return {};
        },
      };
    },
  };
}

export type AppShellCall = (
  alias: string,
  method: string,
  input?: unknown,
  projectId?: string,
) => Promise<unknown>;

export function appShellClient(
  plugins: Pick<PluginService, "serviceHandle">,
): AppShellCall {
  return async (alias, method, input, projectId) => {
    const service = plugins.serviceHandle(APP_SHELL_OWNER, alias, projectId);
    if (!service) throw new Error(`Workspace service unavailable: ${alias}`);
    return service.call(method, input, projectId ? { projectId } : undefined);
  };
}
