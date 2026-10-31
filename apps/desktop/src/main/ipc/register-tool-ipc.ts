import { mcpConfigInput, parseMcpSource } from "../extensions/mcp-source";
import { ipcMain } from "electron";
import type { ToolSettingsService } from "../tools/tool-settings-service";
import { z } from "zod";
import type { McpService } from "../mcp/mcp-service";
import type { ApprovalService } from "../tools/approval-service";

const idSchema = z.string().uuid();
const mcpIdSchema = z.string().min(1).max(200);
const configSchema = mcpConfigInput.extend({ id: mcpIdSchema.optional() });
const scopeSchema = z
  .object({
    projectId: z.string().min(1).max(80).nullable(),
    sessionId: z.string().uuid().optional(),
  })
  .strict();

export function registerToolIpc(
  mcp: McpService,
  approvals: ApprovalService,
  settings: ToolSettingsService,
): void {
  ipcMain.handle("tools:settings", (_event, scope: unknown) =>
    settings.settings(scopeSchema.optional().parse(scope)),
  );
  ipcMain.handle("tools:set-loading-mode", (_event, input: unknown) => {
    const value = z
      .object({
        ids: z.array(z.string().min(1).max(200)).max(200),
        mode: z.enum(["off", "resident", "on-demand"]).nullable(),
        scope: scopeSchema.optional(),
      })
      .strict()
      .parse(input);
    return settings.setLoadingMode(value.ids, value.mode, value.scope);
  });
  ipcMain.handle("tools:set-enabled", (_event, input: unknown) => {
    const value = z
      .object({
        ids: z.array(z.string().min(1).max(200)).max(200),
        enabled: z.boolean().nullable(),
        owner: z.boolean(),
        scope: scopeSchema.optional(),
      })
      .strict()
      .parse(input);
    return settings.setEnabled(
      value.ids,
      value.enabled,
      value.owner,
      value.scope,
    );
  });
  ipcMain.handle("mcp:list", (_event, scope: unknown) =>
    mcp.listCustom(scopeSchema.optional().parse(scope)),
  );
  ipcMain.handle("mcp:save", (_event, input: unknown) => {
    const value = configSchema.parse(input);
    return mcp.save(value);
  });
  ipcMain.handle("mcp:import", async (_event, source: unknown) => {
    await mcp.importConfigs(
      parseMcpSource(z.string().max(1000000).parse(source)),
    );
  });
  const connectionScope = (input: unknown) =>
    typeof input === "string"
      ? { id: mcpIdSchema.parse(input), scope: undefined }
      : z
          .object({ id: mcpIdSchema, scope: scopeSchema.optional() })
          .strict()
          .parse(input);
  ipcMain.handle("mcp:login", (_event, input: unknown) => {
    const value = connectionScope(input);
    return mcp.login(value.id, value.scope);
  });
  ipcMain.handle("mcp:cancel-login", (_event, id: unknown) =>
    mcp.cancelLogin(mcpIdSchema.parse(id)),
  );
  ipcMain.handle("mcp:logout", (_event, id: unknown) =>
    mcp.logout(mcpIdSchema.parse(id)),
  );
  ipcMain.handle("mcp:connect", (_event, input: unknown) => {
    const value = connectionScope(input);
    return mcp.connect(value.id, value.scope);
  });
  ipcMain.handle("mcp:disconnect", (_event, input: unknown) => {
    const value = connectionScope(input);
    return mcp.disconnect(value.id, value.scope);
  });
  ipcMain.handle("mcp:set-enabled", (_event, input: unknown) => {
    const value = z
      .object({
        id: mcpIdSchema,
        enabled: z.boolean().nullable(),
        scope: scopeSchema.optional(),
      })
      .strict()
      .parse(input);
    return mcp.setEnabled(value.id, value.enabled, value.scope);
  });
  ipcMain.handle("mcp:remove", (_event, id: unknown) =>
    mcp.remove(mcpIdSchema.parse(id)),
  );
  ipcMain.handle("approvals:remembered", () => approvals.remembered());
  ipcMain.handle("approvals:mode", () => approvals.mode());
  ipcMain.handle("approvals:set-mode", (_event, input: unknown) =>
    approvals.setMode(z.enum(["ask", "smart", "full"]).parse(input)),
  );
  ipcMain.handle("approvals:revoke", (_event, id: unknown) =>
    approvals.revoke(idSchema.parse(id)),
  );
  ipcMain.handle("approvals:list", () => approvals.list());
  ipcMain.handle("approvals:resolve", (_event, input: unknown) => {
    const { id, allow, remember } = z
      .object({
        id: idSchema,
        allow: z.boolean(),
        remember: z.boolean().optional(),
      })
      .strict()
      .parse(input);
    return approvals.resolve(id, allow, remember);
  });
}
