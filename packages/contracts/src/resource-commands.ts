import type { PluginCommandDeclaration } from "./plugin-declarations";
export const RESOURCE_COMMAND_DEFINITIONS: readonly PluginCommandDeclaration[] =
  [
    {
      id: "pal.host.resources.prepare",
      title: "Prepare session resource storage",
      visibility: "public",
      requiredPermissions: ["pal.fs.write"],
      inputSchema: { type: "object", additionalProperties: false },
    },
    {
      id: "pal.host.resources.read",
      title: "Read binary resource",
      visibility: "public",
      readOnly: true,
      requiredPermissions: ["pal.fs.read"],
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["path"],
        properties: { path: { type: "string", minLength: 1, maxLength: 2000 } },
      },
    },
    {
      id: "pal.host.resources.save",
      title: "Save session resource",
      visibility: "public",
      requiredPermissions: ["pal.fs.write"],
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["data", "name", "mimeType"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 128 },
          mimeType: { type: "string", minLength: 3, maxLength: 128 },
          data: {
            type: "string",
            minLength: 1,
            maxLength: 35000000,
            pattern: "^[A-Za-z0-9+/]+={0,2}$",
          },
          metadata: {
            type: "object",
            maxProperties: 30,
            additionalProperties: {
              anyOf: [
                { type: "string", maxLength: 40000 },
                { type: "number" },
                { type: "boolean" },
                { type: "null" },
                {
                  type: "array",
                  maxItems: 8,
                  items: { type: "string", maxLength: 2000 },
                },
              ],
            },
          },
        },
      },
    },
  ];
