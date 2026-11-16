import type { PluginCommandDeclaration } from "./plugin-declarations";
export const CONNECTION_TASK_COMMAND_DEFINITIONS: readonly PluginCommandDeclaration[] =
  [
    {
      id: "yomni.host.connections.list",
      title: "List task connections",
      visibility: "public",
      readOnly: true,
      requiredPermissions: ["yomni.models.generate"],
      inputSchema: { type: "object", additionalProperties: false },
    },
    {
      id: "yomni.host.connections.run",
      title: "Run connection task",
      visibility: "public",
      requiredPermissions: ["yomni.models.generate", "yomni.fs.read"],
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["connectionId", "capability", "content"],
        properties: {
          connectionId: { type: "string", minLength: 1, maxLength: 200 },
          model: { type: "string", maxLength: 200 },
          capability: { type: "string", minLength: 1, maxLength: 120 },
          content: { type: "string", minLength: 1, maxLength: 40000 },
          references: {
            type: "array",
            maxItems: 8,
            items: { type: "string", maxLength: 2000 },
          },
        },
      },
    },
  ];
