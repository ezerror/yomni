import { WORKSPACE_MODE_KIND, WORKSPACE_MODE_SLOT } from "@yomni/contracts";
import { PLATFORM_MAIN_WINDOW_SLOT } from "@yomni/contracts/platform-window";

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
        description: { type: "string" },
        icon: { type: "string" },
        order: { type: "number" },
        default: { type: "boolean" },
        resolveConversation: { type: "string", minLength: 1 },
        conversationSource: { const: "project" },
        layout: { const: "shared" },
        sidebarSection: { const: true },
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

export const rootWindow = {
  id: "yomni.app-shell.window",
  target: { slot: PLATFORM_MAIN_WINDOW_SLOT, version: 1 },
  content: { frontend: "main" },
};
