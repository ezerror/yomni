import { basename, relative } from "node:path";
import type { PluginCommandExecution } from "@yomni/contracts";
import type { ProjectSnapshot } from "@yomni/contracts/projects";
import type { HistoryContext, HistoryWorkspace } from "./session-history-service";

type WorktreeList = { entries?: { path: string; branch?: string; resourceId?: string }[] };

export function historyWorkspaces(projects: (signal: AbortSignal) => Promise<ProjectSnapshot> | undefined) {
  return async (context: HistoryContext, command?: PluginCommandExecution["command"]): Promise<HistoryWorkspace[]> => {
    const catalog = await projects(context.signal)?.catch(() => undefined);
    const entries: HistoryWorkspace[] = (catalog?.items ?? [])
      .filter((project) => project.source === "local")
      .map((project) => ({ path: project.path, projectId: project.id, projectName: project.name, resourceId: project.resourceId }));
    const project = entries.find((item) => item.projectId === context.projectId);
    if (!project) return entries;
    if (command) {
      const listed = await command.execute("yomni.worktrees.list", {}).catch(() => undefined) as WorktreeList | undefined;
      for (const item of listed?.entries ?? []) {
        if (relative(project.path, item.path)) entries.push({
          path: item.path, projectId: project.projectId!, projectName: project.projectName,
          worktree: item.branch ?? basename(item.path), ...(item.resourceId ? { resourceId: item.resourceId } : {}),
        });
      }
    } else if (context.workspaces?.some((entry) => !entry.worktree && entry.projectId === project.projectId &&
      entry.path === project.path && entry.resourceId === project.resourceId)) {
      for (const item of context.workspaces) {
        if (item.worktree && item.projectId === project.projectId && item.resourceId)
          entries.push({ ...item, projectName: project.projectName });
      }
    }
    return entries;
  };
}
