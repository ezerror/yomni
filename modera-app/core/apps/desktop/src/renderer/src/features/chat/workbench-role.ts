import { z } from "zod";

const roleSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const workbenchRoleKey = (
  projectId: string,
  contributionId: string,
  workspaceKey: string,
) =>
  `modera.workbench.role.v1:${[projectId, contributionId, workspaceKey].map(encodeURIComponent).join(":")}`;

export function readWorkbenchRole(key: string): string | undefined {
  try {
    const value = localStorage.getItem(key);
    const parsed = roleSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return;
  }
}

export function writeWorkbenchRole(key: string, roleId?: string): void {
  if (roleId) localStorage.setItem(key, roleSchema.parse(roleId));
  else localStorage.removeItem(key);
}
