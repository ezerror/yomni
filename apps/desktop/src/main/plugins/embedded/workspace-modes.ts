import type { PluginSource } from "@anypal/plugin-host";
import { WORKSPACE_MODE_KIND, WORKSPACE_MODE_SLOT } from "@anypal/contracts";

export const WORKSPACE_SHELL_OWNER = "pal.app-shell";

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
/** Application UI composition, independent of every business service. */
export const workspaceShellSource: PluginSource = {
  manifest: {
    id: WORKSPACE_SHELL_OWNER,
    name: "Workspace composition",
    apiVersion: 1,
    version: "1.0.0",
    main: "embedded",
    category: "system",
    permissions: [],
    contributions: ["kinds", "slots"],
    declarations: {
      provides: { kinds: workspaceModeKinds, slots: workspaceModeSlots },
    },
  },
  async load() {
    return {
      activate: async () => ({
        kinds: workspaceModeKinds,
        slots: workspaceModeSlots,
      }),
    };
  },
};
