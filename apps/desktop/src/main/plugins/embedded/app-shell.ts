import type { PluginSource } from "@anypal/plugin-host";
import type { PluginService } from "../plugin-service";
import { EXECUTOR_READ } from "./executors";
import { EXECUTOR_CATALOG_CONTRACT } from "@anypal/contracts";
import { WORKSPACE_MODE_KIND, WORKSPACE_MODE_SLOT } from "@anypal/contracts";
import {
  CONVERSATION_READ,
  CONVERSATION_WRITE,
} from "./conversation-operations";

export const APP_SHELL_OWNER = "pal.app-shell";

export const workspaceModeKinds = [
  {
    id: WORKSPACE_MODE_KIND,
    version: 1,
    mode: "ui" as const,
    contextSchema: {
      type: "object",
      additionalProperties: false,
      properties: { locale: { type: "string" } },
      required: ["locale"],
    },
    contentSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        title: { type: "string", minLength: 1 },
        icon: { type: "string" },
        order: { type: "number" },
        default: { type: "boolean" },
        resolveConversation: { type: "string", minLength: 1 },
        conversationSource: { const: "project" },
        locales: { type: "object" },
        component: {
          type: "object",
          additionalProperties: false,
          properties: {
            module: { type: "string", minLength: 1 },
            export: { type: "string", minLength: 1 },
          },
          required: ["module", "export"],
        },
        props: { type: "object" },
      },
      required: ["title", "component", "props"],
    },
  },
];
export const workspaceModeSlots = [
  {
    id: WORKSPACE_MODE_SLOT,
    version: 1,
    kind: { id: WORKSPACE_MODE_KIND, version: 1 },
  },
];
const projectMode = {
  id: `${APP_SHELL_OWNER}.projects`,
  target: { slot: WORKSPACE_MODE_SLOT, version: 1 },
  content: {
    title: "Projects",
    icon: "folder",
    order: 0,
    default: true,
    conversationSource: "project",
    locales: { "zh-CN": { title: "项目" } },
    component: { module: "projects", export: "default" },
    props: {},
  },
  commands: [],
};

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
      contributions: ["kinds", "slots", "slotContributions"],
      declarations: {
        provides: { kinds: workspaceModeKinds, slots: workspaceModeSlots },
        consumes: { slots: [projectMode] },
      },
      hostRenderers: { projects: { root: ".", entry: "projects.js" } },
      permissions: [
        EXECUTOR_READ,
        "pal.app-projects.read",
        "pal.app-projects.write",
        CONVERSATION_READ,
        CONVERSATION_WRITE,
      ],
      consumes: {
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
          return {
            kinds: workspaceModeKinds,
            slots: workspaceModeSlots,
            slotContributions: [projectMode],
          };
        },
      };
    },
    async readFrontend(name, path) {
      if (name !== "projects" || path !== "projects.js")
        throw new Error("Unknown workspace asset");
      return {
        mime: "text/javascript",
        body: new TextEncoder().encode(
          "export default function Projects(props) { return props.defaultLayout; }",
        ),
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
