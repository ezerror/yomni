import { useEffect, useMemo, useState } from "react";
import type { ProjectSnapshot } from "@yomni/contracts";
import type { ConversationWorkflowSummary } from "@yomni/contracts/conversation-workflow";
import type { ProjectWorktreeIdentities } from "@yomni/contracts/worktrees";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { createFrontendServiceHandle } from "@yomni/plugin-sdk/frontend-services";

export type SidebarWorktrees = Readonly<Record<string, ProjectWorktreeIdentities>>;
type WorktreeRequest = [projectId: string, projectPath: string, paths: string[]];
type WorktreeResult = { projectPath: string; identities: ProjectWorktreeIdentities };
const empty: SidebarWorktrees = {};

export function sidebarWorktreeFor(item: ConversationWorkflowSummary, worktrees?: SidebarWorktrees) {
  const identities = item.projectId ? worktrees?.[item.projectId] : undefined;
  const bound = item.workspaceBinding?.path;
  return bound ? identities?.bindings.find(({ path }) => path === bound)?.worktree : identities?.project;
}

export function useSidebarWorktrees(
  projects: ProjectSnapshot["items"],
  conversations: readonly ConversationWorkflowSummary[],
  visible: boolean,
): SidebarWorktrees {
  const { services } = useApplicationPlatform();
  const request = useMemo(() => {
    const pathsByProject = new Map<string, Set<string>>();
    for (const item of conversations) {
      if (!item.projectId || item.deletedAt) continue;
      const paths = pathsByProject.get(item.projectId) ?? new Set<string>();
      if (item.workspaceBinding) paths.add(item.workspaceBinding.path);
      pathsByProject.set(item.projectId, paths);
    }
    return JSON.stringify(projects.flatMap(({ id, source, path }): WorktreeRequest[] => {
      const bindings = pathsByProject.get(id);
      return source === "local" && bindings ? [[id, path, [...bindings].sort()]] : [];
    }));
  }, [conversations, projects]);
  const [loaded, setLoaded] = useState<{
    service: typeof services;
    results: Record<string, WorktreeResult>;
  }>();

  useEffect(() => {
    const query = JSON.parse(request) as WorktreeRequest[];
    if (!visible || query.length === 0) return;
    const controller = new AbortController();
    const handle = createFrontendServiceHandle(services, "worktreeCatalog");
    let pending = false;
    let lastRefresh = -Infinity;
    const refresh = async () => {
      if (pending || document.hidden || performance.now() - lastRefresh < 1500) return;
      pending = true;
      try {
        const read = async ([projectId, projectPath, paths]: WorktreeRequest) => {
          const identities = (await handle.call("identities", { paths }, {
            projectId,
            signal: controller.signal,
          })) as ProjectWorktreeIdentities;
          return [projectId, { projectPath, identities }] as const;
        };
        // Each project can launch several Git processes. Bound their concurrency.
        const result: PromiseSettledResult<Awaited<ReturnType<typeof read>>>[] = [];
        for (let i = 0; i < query.length; i += 3) {
          if (controller.signal.aborted || document.hidden) return;
          result.push(...await Promise.allSettled(query.slice(i, i + 3).map(read)));
        }
        if (controller.signal.aborted) return;
        lastRefresh = performance.now();
        const results = Object.fromEntries(result.flatMap((item) =>
          item.status === "fulfilled" ? [item.value] : [],
        ));
        setLoaded((previous) => previous?.service === services &&
          JSON.stringify(previous.results) === JSON.stringify(results)
          ? previous : { service: services, results });
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [request, services, visible]);

  return useMemo(() => {
    if (loaded?.service !== services) return empty;
    return Object.fromEntries(projects.flatMap(({ id, path, source }) => {
      const result = loaded.results[id];
      return source === "local" && result?.projectPath === path ? [[id, result.identities] as const] : [];
    }));
  }, [loaded, projects, services]);
}
