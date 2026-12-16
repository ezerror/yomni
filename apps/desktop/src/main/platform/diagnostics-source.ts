import { z } from "zod";
import { DIAGNOSTICS_CONTRACT, type DiagnosticRange } from "@yomni/contracts";
import type { PluginSource } from "@yomni/plugin-host";
import type { DiagnosticLog } from "../infrastructure/diagnostic-log";

const owner = "yomni.diagnostics";
const record = owner + ".record",
  manage = owner + ".manage";
const event = z
  .object({
    operation: z.string().regex(/^[a-z][a-z0-9.-]{0,79}$/),
    level: z.enum(["info", "warn", "error"]),
    code: z.string().max(80).optional(),
    frames: z.array(z.string().max(20)).max(5).optional(),
    attempt: z.number().int().min(0).max(100).optional(),
    causes: z.array(z.string().max(80)).max(4).optional(),
    durationMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    status: z.number().int().min(100).max(599).optional(),
    rpcCode: z.number().int().min(-2147483648).max(2147483647).optional(),
    exitCode: z.number().int().min(-2147483648).max(4294967295).optional(),
    syscall: z.string().max(32).optional(),
    reason: z.string().max(40).optional(),
  })
  .strict();
const range = z
  .object({ hours: z.union([z.literal(1), z.literal(24), z.literal(168)]) })
  .strict();
const permissions = [
  {
    id: record,
    title: "Record diagnostic events",
    description: "Write structured local diagnostic events",
    scope: "global" as const,
  },
  {
    id: manage,
    title: "Manage diagnostics",
    description: "Inspect, export or clear local diagnostic logs",
    scope: "global" as const,
  },
];
const operations = [
  "record",
  "summary",
  "export",
  "clear",
  "open",
  "verbose",
] as const;
function access(writeOnly: boolean) {
  const permission = permissions[writeOnly ? 0 : 1]!;
  return {
    ...permission,
    group: {
      id: owner,
      title: "Logs and diagnostics",
      locales: { zh: { title: "日志与诊断" } },
    },
    effect: "write" as const,
    locales: {
      zh: writeOnly
        ? { title: "记录诊断事件", description: "写入本地结构化诊断事件" }
        : {
            title: "管理诊断日志",
            description: "查看、导出或清理本地诊断日志",
          },
    },
  };
}
export function diagnosticsSource(
  log: DiagnosticLog,
  ports: {
    save(
      hours: DiagnosticRange,
      signal: AbortSignal,
    ): Promise<{ saved: boolean }>;
    open(): Promise<void>;
  },
): PluginSource {
  return {
    manifest: {
      id: owner,
      name: "Logs and diagnostics",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [record, manage],
      contributions: ["permissions", "services"],
      provides: { "yomni.diagnostics.events": DIAGNOSTICS_CONTRACT },
      declarations: {
        provides: {
          permissions,
          access: [
            ...permissions.map(({ id }) => ({
              ...access(id === record),
              target: { kind: "permission" as const, id },
            })),
            ...operations.map((operation) => ({
              ...access(operation === "record"),
              id: owner + ".method." + operation,
              effect:
                operation === "summary"
                  ? ("read" as const)
                  : ("write" as const),
              target: {
                kind: "service-method" as const,
                contract: DIAGNOSTICS_CONTRACT.contract,
                operation,
              },
            })),
          ],
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        permissions,
        services: {
          "yomni.diagnostics.events": {
            ...DIAGNOSTICS_CONTRACT,
            methods: {
              record: {
                requiredPermissions: [record],
                call: (input, ctx) =>
                  log.record(ctx.caller, event.parse(input), ctx.sessionId),
              },
              summary: {
                requiredPermissions: [manage],
                call: () => log.summary(),
              },
              export: {
                requiredPermissions: [manage],
                timeoutMs: 300000,
                call: (input, ctx) =>
                  ports.save(range.parse(input).hours, ctx.signal),
              },
              open: { requiredPermissions: [manage], call: () => ports.open() },
              clear: { requiredPermissions: [manage], call: () => log.clear() },
              verbose: {
                requiredPermissions: [manage],
                call: async (input) => {
                  log.verbose = z
                    .object({ enabled: z.boolean() })
                    .strict()
                    .parse(input).enabled;
                },
              },
            },
          },
        },
      }),
    }),
  };
}
