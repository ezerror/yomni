import type { PluginCapabilityDefinition } from "./plugin-providers";
export interface OpenFileInput {
  path: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  preview?: boolean;
  /** On a user-facing surface, open in the registered workspace that owns the path. */
  preferOwningWorktree?: boolean;
}
export interface OpenFileResult {
  opened: boolean;
}
export const FILE_OPEN_CAPABILITY: PluginCapabilityDefinition = {
  id: "yomni.files.open",
  version: 1,
  title: "Open files",
  approval: {
    fields: [{ key: "path", label: "File", format: "workspace-path" }],
  },
  locales: { zh: { title: "打开文件", labels: { path: "文件" } } },
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1, maxLength: 4096 },
      preview: { type: "boolean" },
      preferOwningWorktree: { type: "boolean" },
      ...Object.fromEntries(
        ["line", "column", "endLine", "endColumn"].map((key) => [
          key,
          { type: "integer", minimum: 1, maximum: 2147483647 },
        ]),
      ),
    },
    required: ["path"],
    additionalProperties: false,
  },
};
