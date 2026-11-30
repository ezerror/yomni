import type { AutomationOverviewEntry } from "@yomni/contracts";
import {
  createFrontendServiceHandle,
  type FrontendServiceTransport,
} from "@yomni/plugin-sdk/frontend-services";
import { domainProjectId } from "./project-scope";

const sources = ["schedulerAutomations", "workflowAutomations"] as const;
export type AutomationOverviewSource = (typeof sources)[number];

export interface AutomationOverviewSnapshot {
  readonly entries: readonly AutomationOverviewEntry[];
  readonly unavailable: readonly AutomationOverviewSource[];
}

export function automationOverviewScope(
  activeProjectId: string,
  navigationScope: string,
) {
  const projectId =
    navigationScope === "independent"
      ? undefined
      : domainProjectId(activeProjectId);
  return { projectId, workspaceId: projectId ?? "independent" };
}

export async function readAutomationOverview(
  transport: FrontendServiceTransport,
  projectId: string | undefined,
  signal: AbortSignal,
): Promise<AutomationOverviewSnapshot> {
  const scope = { projectId, sessionId: undefined, signal };
  const results = await Promise.allSettled(
    sources.map(async (source) => {
      const entries = (await createFrontendServiceHandle(
        transport,
        source,
      ).call("list", {}, scope)) as readonly AutomationOverviewEntry[];
      return entries.filter((entry) => entry.projectId === projectId);
    }),
  );
  signal.throwIfAborted();
  const entries: AutomationOverviewEntry[] = [];
  const unavailable: AutomationOverviewSource[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") entries.push(...result.value);
    else unavailable.push(sources[index]!);
  });
  return { entries, unavailable };
}

function scheduledTime(entry: AutomationOverviewEntry): number {
  if (entry.next.kind !== "scheduled") return Infinity;
  const time = Date.parse(entry.next.at);
  return Number.isFinite(time) ? time : Infinity;
}

const stateOrder: Record<AutomationOverviewEntry["state"], number> = {
  active: 0,
  paused: 1,
  unavailable: 2,
  completed: 3,
};

export function automationOverviewRows(
  entries: readonly AutomationOverviewEntry[],
  locale: string,
): AutomationOverviewEntry[] {
  return [...entries].sort(
    (first, second) =>
      stateOrder[first.state] - stateOrder[second.state] ||
      scheduledTime(first) - scheduledTime(second) ||
      first.title.localeCompare(second.title, locale) ||
      first.id.localeCompare(second.id),
  );
}
