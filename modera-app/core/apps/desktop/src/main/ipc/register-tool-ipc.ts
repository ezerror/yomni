import { mcpConfigInput } from "../extensions/mcp-source";
import { ipcMain } from "electron";
import type { ToolSettingsService } from "../tools/tool-settings-service";
import { z } from "zod";
import type { McpService } from "../mcp/mcp-service";
import type { ApprovalService } from "../tools/approval-service";

const idSchema = z.string().uuid();
const configSchema = mcpConfigInput.extend({ id: idSchema.optional() });

export function registerToolIpc(
  mcp: McpService,
  approvals: ApprovalService,
  settings: ToolSettingsService,
): void {
  ipcMain.handle("tools:settings", () => settings.settings());
  ipcMain.handle("tools:set-enabled", (_event, input: unknown) => {
    const value = z
      .object({
        ids: z.array(z.string().min(1).max(200)).max(200),
        enabled: z.boolean(),
        owner: z.boolean(),
      })
      .strict()
      .parse(input);
    return settings.setEnabled(value.ids, value.enabled, value.owner);
  });
  ipcMain.handle("mcp:list", () => mcp.list());
  ipcMain.handle("mcp:save", (_event, input: unknown) => {
    const value = configSchema.parse(input);
    return mcp.save({
      name: value.name,
      url: value.url,
      ...(value.id ? { id: value.id } : {}),
    });
  });
  ipcMain.handle("mcp:connect", (_event, id: unknown) =>
    mcp.connect(idSchema.parse(id)),
  );
  ipcMain.handle("mcp:disconnect", (_event, id: unknown) =>
    mcp.disconnect(idSchema.parse(id)),
  );
  ipcMain.handle("mcp:remove", (_event, id: unknown) =>
    mcp.remove(idSchema.parse(id)),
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
