import type { PluginCapabilityDefinition } from "./plugin-providers";
export interface OpenFileInput {
  path: string;
}
export interface OpenFileResult {
  opened: boolean;
}
export const FILE_OPEN_CAPABILITY: PluginCapabilityDefinition = {
  id: "files.open",
  version: 1,
  title: "Open files",
  approval: {
    fields: [{ key: "path", label: "File", format: "workspace-path" }],
  },
  locales: { zh: { title: "���ļ�", labels: { path: "�ļ�" } } },
  inputSchema: {
    type: "object",
    properties: { path: { type: "string", minLength: 1, maxLength: 4096 } },
    required: ["path"],
    additionalProperties: false,
  },
};
