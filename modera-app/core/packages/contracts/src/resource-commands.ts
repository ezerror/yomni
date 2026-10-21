import type { PluginCommandDeclaration } from "./plugin-declarations";
export const RESOURCE_COMMAND_DEFINITIONS: readonly PluginCommandDeclaration[] =
  [
    {
      id: "pal.host.resources.prepare-image-output",
      title: "Prepare image output",
      visibility: "public",
      requiredPermissions: ["pal.fs.write"],
      inputSchema: { type: "object", additionalProperties: false },
    },
    {
      id: "pal.host.resources.read-image",
      title: "Read image resource",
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
      id: "pal.host.resources.save-image",
      title: "Save image resource",
      visibility: "public",
      requiredPermissions: ["pal.fs.write"],
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["data"],
        properties: {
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
