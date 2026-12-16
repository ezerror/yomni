import type {
  PluginCommandDeclaration,
  PluginPermissionDefinition,
} from "./plugin-declarations";

export const PTY_RETENTION_CODES = [
  "PTY_ENDED",
  "PTY_IN_USE",
  "PTY_ACCOUNT",
  "PTY_STORAGE",
  "PTY_CONNECTION",
  "PTY_WORKSPACE",
] as const;
export type PtyRetentionCode = (typeof PTY_RETENTION_CODES)[number];

export interface ProcessSnapshot {
  processId: string;
  mode: "pipe" | "pty";
  status: "running" | "stopping" | "exited";
  pid?: number | undefined;
  cwd: string;
  binding: { projectId?: string | undefined; sessionId?: string | undefined };
  baseCursor: number;
  nextCursor: number;
  exit?: { code: number | null; signal?: string; reason?: string };
  /** Present only on reconnect-capable local session PTYs. */
  terminal?: {
    retained: boolean;
    reconnected: boolean;
    executable: string;
    cols: number;
    rows: number;
  };
}
export interface ProcessReadResult extends ProcessSnapshot {
  lostOutput: boolean;
  chunks: { stream: "stdout" | "stderr" | "pty"; data: string }[];
  hasMore: boolean;
}
export const PROCESS_PERMISSION_DEFINITIONS: readonly PluginPermissionDefinition[] =
  [
    {
      id: "yomni.process.spawn",
      title: "运行进程",
      scope: "project",
      description: "以当前系统用户权限执行程序；工作目录不构成文件系统沙箱",
    },
  ];
const id = { type: "string", minLength: 1, maxLength: 100 };
const integer = (minimum: number, maximum: number) => ({
  type: "integer",
  minimum,
  maximum,
});
export const PROCESS_COMMAND_DEFINITIONS: readonly PluginCommandDeclaration[] =
  [
    {
      name: "start",
      required: ["mode", "executable", "cwd"],
      properties: {
        mode: { enum: ["pipe", "pty"] },
        executable: { type: "string", minLength: 1, maxLength: 4096 },
        args: {
          type: "array",
          maxItems: 256,
          items: { type: "string", maxLength: 262144 },
        },
        cwd: { type: "string", minLength: 1, maxLength: 4096 },
        scope: { enum: ["session", "project"] },
        lifetime: { enum: ["scope", "request"] },
        stdin: { type: "boolean" },
        maxBufferChars: integer(65536, 24 * 1024 * 1024),
        stdoutEncoding: { enum: ["utf8", "base64"] },
        env: {
          type: "object",
          maxProperties: 256,
          additionalProperties: {
            anyOf: [{ type: "string", maxLength: 32768 }, { type: "null" }],
          },
        },
        timeoutMs: integer(1, 1800000),
        terminalKey: id,
        waitForSize: { type: "boolean" },
        cols: integer(2, 500),
        rows: integer(1, 300),
      },
    },
    {
      name: "reconnect",
      required: ["terminalKey"],
      properties: { terminalKey: id },
    },
    {
      name: "retain",
      required: ["processId", "enabled"],
      properties: { processId: id, enabled: { type: "boolean" } },
    },
    // The caller and conversation come solely from the bound command context.
    { name: "release-retained", required: [], properties: {} },
    {
      name: "read",
      required: ["processId"],
      properties: {
        processId: id,
        cursor: integer(0, Number.MAX_SAFE_INTEGER),
        maxChars: integer(1, 65536),
        waitMs: integer(0, 1000),
      },
    },
    {
      name: "write",
      required: ["processId", "data"],
      properties: { processId: id, data: { type: "string", maxLength: 65536 } },
    },
    {
      // Complete, bounded pipe input; transport buffering is owned by the host.
      name: "send-input",
      required: ["processId", "data"],
      properties: {
        processId: id,
        data: { type: "string", maxLength: 16 * 1024 * 1024 },
      },
    },
    {
      name: "close-stdin",
      required: ["processId"],
      properties: { processId: id },
    },
    {
      name: "resize",
      required: ["processId", "cols", "rows"],
      properties: {
        processId: id,
        cols: integer(2, 500),
        rows: integer(1, 300),
      },
    },
    { name: "release", required: ["processId"], properties: { processId: id } },
    { name: "stop", required: ["processId"], properties: { processId: id } },
    { name: "list", required: [], properties: {} },
  ].map(({ name, required, properties }) => ({
    id: `yomni.process.${name}`,
    title: `进程：${name}`,
    visibility: "public",
    readOnly: ["read", "list"].includes(name),
    requiredPermissions: ["yomni.process.spawn"],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required,
      properties,
    },
  }));
