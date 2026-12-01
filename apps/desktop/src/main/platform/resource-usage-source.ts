import type { PluginSource } from "@yomni/plugin-host";
import {
  PLATFORM_RESOURCE_USAGE_CONTRACT,
  PLATFORM_RESOURCE_USAGE_READ,
  RESOURCE_PROCESS_INVENTORY_CONTRACT,
  RESOURCE_PROCESS_INVENTORY_READ,
  resourceWorkspaceKey,
  type ResourceMemoryHistory,
  type ResourceProcessEntry,
  type ResourceProcessUsage,
  type ResourceUsageSnapshot,
  type ResourceWorkspaceMemoryHistory,
} from "@yomni/contracts/resource-usage";
import { z } from "zod";
import {
  sampleNativeProcesses,
  type ProcessSample,
} from "./resource-process-sampler";

const owner = "yomni.platform.resource-usage";
const output = `${owner}.measurements`;
const applicationId = "application";
const memorySampleLimit = 60;
const memoryHistoryIdleMs = 10 * 60 * 1000;
const read = {
  id: PLATFORM_RESOURCE_USAGE_READ,
  title: "Read application resource usage",
  description: "Read CPU and memory usage of this application's live processes",
  scope: "global" as const,
};
const empty = z.object({}).strict();
const inventory = z
  .array(
    z.object({
      kind: z.enum(["agent", "process"]),
      id: z.string().min(1),
      label: z.string().min(1).optional(),
      owner: z.string().optional(),
      pid: z.number().int().positive().optional(),
      pids: z.array(z.number().int().positive()).max(128).optional(),
      workspacePath: z.string().optional(),
      projectId: z.string().optional(),
      sessionId: z.string().optional(),
      remote: z.boolean().optional(),
    }),
  )
  .max(512);

type ApplicationMetric = {
  readonly pid: number;
  readonly memory: { readonly workingSetSize: number };
  readonly cpu: { readonly percentCPUUsage: number };
};
type Measurements = Pick<ResourceProcessUsage, "cpuPercent" | "memoryBytes">;

function positiveOrZero(value: number) {
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Assign each process to its nearest registered root, so child trees never overlap. */
export function attributeResources(
  applicationPid: number,
  applicationMetrics: readonly ApplicationMetric[],
  entries: readonly ResourceProcessEntry[],
  current?: ProcessSample,
  previous?: ProcessSample,
): Pick<ResourceUsageSnapshot, "application" | "processes"> {
  const processes = new Map(current?.processes.map((row) => [row.pid, row]));
  const previousProcesses = new Map(
    previous?.processes.map((row) => [row.pid, row]),
  );
  const chrome = new Map(applicationMetrics.map((row) => [row.pid, row]));
  const elapsed =
    current && previous ? (current.observedAt - previous.observedAt) / 1000 : 0;
  const ancestry = (pid: number): number[] => {
    const chain = [pid];
    const seen = new Set(chain);
    let cursor = processes.get(pid);
    while (cursor) {
      const parent = cursor.parentPid;
      if (!parent || seen.has(parent)) break;
      const parentEntry = processes.get(parent);
      if (parentEntry && parentEntry.startedAt > cursor.startedAt) break;
      chain.push(parent);
      seen.add(parent);
      cursor = parentEntry;
    }
    return chain;
  };
  const roots = new Map<number, string>();
  for (const item of entries) {
    if (item.remote) continue;
    const pids = item.pids ?? (item.pid === undefined ? [] : [item.pid]);
    for (const pid of pids) {
      if (pid === applicationPid || !processes.has(pid) || roots.has(pid))
        continue;
      if (!item.hostOwned && !ancestry(pid).includes(applicationPid)) continue;
      roots.set(pid, item.id);
    }
  }
  const buckets = new Map<string, Measurements[]>();
  for (const pid of new Set([...processes.keys(), ...chrome.keys()])) {
    const chain = ancestry(pid);
    if (
      current?.collectorPid !== undefined &&
      chain.includes(current.collectorPid)
    )
      continue;
    const target =
      chain.map((id) => roots.get(id)).find(Boolean) ??
      (chain.includes(applicationPid) || chrome.has(pid)
        ? applicationId
        : undefined);
    if (!target) continue;
    const row = processes.get(pid);
    const old = previousProcesses.get(pid);
    const app = chrome.get(pid);
    const memoryBytes =
      row?.memoryBytes ??
      (app ? positiveOrZero(app.memory.workingSetSize * 1024) : undefined);
    let cpuPercent: number | undefined;
    if (
      elapsed > 0 &&
      row?.cpuSeconds !== undefined &&
      old?.cpuSeconds !== undefined &&
      row.startedAt === old.startedAt
    ) {
      cpuPercent = positiveOrZero(
        ((row.cpuSeconds - old.cpuSeconds) * 100) / elapsed,
      );
    } else if (!current && app) {
      cpuPercent = positiveOrZero(app.cpu.percentCPUUsage);
    }
    const value = {
      ...(cpuPercent === undefined ? {} : { cpuPercent }),
      ...(memoryBytes === undefined ? {} : { memoryBytes }),
    };
    const bucket = buckets.get(target);
    if (bucket) bucket.push(value);
    else buckets.set(target, [value]);
  }
  const totals = (id: string): Measurements => {
    const values = buckets.get(id) ?? [];
    const allCpu =
      values.length && values.every((value) => value.cpuPercent !== undefined);
    const allMemory =
      values.length && values.every((value) => value.memoryBytes !== undefined);
    return {
      ...(allCpu
        ? {
            cpuPercent: values.reduce(
              (sum, value) => sum + value.cpuPercent!,
              0,
            ),
          }
        : {}),
      ...(allMemory
        ? {
            memoryBytes: values.reduce(
              (sum, value) => sum + value.memoryBytes!,
              0,
            ),
          }
        : {}),
    };
  };
  return {
    application: {
      id: applicationId,
      kind: "application",
      ...totals(applicationId),
    },
    processes: entries.map(
      ({ hostOwned: _hostOwned, pid: _pid, pids: _pids, ...entry }) => ({
        ...entry,
        ...totals(entry.id),
      }),
    ),
  };
}

interface MemorySeries {
  readonly observedAt: number;
  readonly memoryBytes: readonly number[];
}

function updateMemorySeries(
  previous: MemorySeries | undefined,
  memoryBytes: number | undefined,
  observedAt: number,
): MemorySeries | undefined {
  const recent =
    previous && observedAt - previous.observedAt < memoryHistoryIdleMs
      ? previous
      : undefined;
  if (memoryBytes === undefined || positiveOrZero(memoryBytes) === undefined)
    return recent;
  return {
    observedAt,
    memoryBytes: [
      ...(recent?.memoryBytes.slice(1 - memorySampleLimit) ?? []),
      memoryBytes,
    ],
  };
}

function memoryHistory() {
  let lastObservation = -Infinity;
  let application: MemorySeries | undefined;
  type WorkspaceSeries = MemorySeries & ResourceWorkspaceMemoryHistory;
  let workspaces = new Map<string, WorkspaceSeries>();
  return (
    sample: ProcessSample | undefined,
    usage: Pick<ResourceUsageSnapshot, "application" | "processes">,
  ): ResourceMemoryHistory => {
    const observedAt = sample?.observedAt;
    if (
      observedAt !== undefined &&
      Number.isFinite(observedAt) &&
      observedAt > lastObservation
    ) {
      lastObservation = observedAt;
      application = updateMemorySeries(
        application,
        usage.application.memoryBytes,
        observedAt,
      );
      const workspaceTotals = new Map<
        string,
        { row: ResourceProcessUsage; memoryBytes: number | undefined }
      >();
      for (const row of usage.processes) {
        if (row.remote) continue;
        const key = resourceWorkspaceKey(row);
        const previous = workspaceTotals.get(key)?.memoryBytes;
        const memoryBytes =
          row.memoryBytes === undefined
            ? previous
            : (previous ?? 0) + row.memoryBytes;
        workspaceTotals.set(key, { row, memoryBytes });
      }
      const next = new Map<string, WorkspaceSeries>();
      for (const [key, { row, memoryBytes }] of workspaceTotals) {
        const series = updateMemorySeries(
          workspaces.get(key),
          memoryBytes,
          observedAt,
        );
        if (series) {
          next.set(key, {
            ...(row.projectId === undefined
              ? {}
              : { projectId: row.projectId }),
            ...(row.workspacePath === undefined
              ? {}
              : { workspacePath: row.workspacePath }),
            ...series,
          });
        }
      }
      workspaces = next;
    }
    return {
      application: application?.memoryBytes ?? [],
      workspaces: [...workspaces.values()].map(
        ({ observedAt: _observedAt, ...workspace }) => workspace,
      ),
    };
  };
}

export function resourceUsageSource(ports: {
  applicationMetrics(): readonly ApplicationMetric[];
  processInventory(): readonly ResourceProcessEntry[];
  sample?(signal: AbortSignal): Promise<ProcessSample>;
}): PluginSource {
  const sample = ports.sample ?? sampleNativeProcesses;
  const memoryMetric =
    sample === sampleNativeProcesses && process.platform === "win32"
      ? ("working-set" as const)
      : undefined;
  const readEndpoint = {
    id: `${owner}.snapshot`,
    title: read.title,
    description: read.description,
    group: {
      id: owner,
      title: "Application resources",
      locales: { zh: { title: "应用资源" } },
    },
    locales: {
      zh: {
        title: "读取应用资源占用",
        description: "读取此应用所属运行进程的 CPU 和内存占用",
      },
    },
    effect: "read" as const,
    scope: read.scope,
    target: {
      kind: "service-method" as const,
      contract: PLATFORM_RESOURCE_USAGE_CONTRACT.contract,
      operation: "snapshot",
    },
  };
  return {
    manifest: {
      id: owner,
      name: "Application resource usage",
      locales: { zh: { name: "应用资源占用" } },
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [read.id, RESOURCE_PROCESS_INVENTORY_READ],
      contributions: ["permissions", "services"],
      declarations: {
        provides: {
          permissions: [read],
          access: [
            {
              ...readEndpoint,
              id: read.id,
              target: { kind: "permission", id: read.id },
            },
            readEndpoint,
          ],
        },
      },
      provides: { [output]: PLATFORM_RESOURCE_USAGE_CONTRACT },
      consumes: {
        runtimeProcesses: {
          ...RESOURCE_PROCESS_INVENTORY_CONTRACT,
          autoBind: true,
          optional: true,
          bindingMode: "dynamic",
        },
      },
    },
    load: async () => ({
      activate: async (host) => {
        let latest: ProcessSample | undefined;
        let pending: Promise<ResourceUsageSnapshot> | undefined;
        const history = memoryHistory();
        async function collect(): Promise<ResourceUsageSnapshot> {
          const { signal } = host;
          const current = await sample(signal).catch(() => undefined);
          signal.throwIfAborted();
          const provider = await host.services?.runtimeProcesses
            ?.call("list", {}, { signal })
            .catch(() => undefined);
          signal.throwIfAborted();
          const validated = inventory.safeParse(provider);
          const roots = ports.processInventory();
          const ids = new Set([
            applicationId,
            ...roots.map((entry) => entry.id),
          ]);
          const runtimes: ResourceProcessEntry[] = [];
          for (const item of validated.data ?? []) {
            if (ids.has(item.id)) continue;
            ids.add(item.id);
            runtimes.push(
              Object.fromEntries(
                Object.entries(item).filter(([, value]) => value !== undefined),
              ) as unknown as ResourceProcessEntry,
            );
          }
          const usage = attributeResources(
            process.pid,
            ports.applicationMetrics(),
            [...roots, ...runtimes],
            current,
            latest,
          );
          if (current && (!latest || current.observedAt > latest.observedAt)) {
            latest = current;
          }
          return {
            sampledAt: Date.now(),
            ...usage,
            ...(memoryMetric === undefined ? {} : { memoryMetric }),
            history: history(current, usage),
          };
        }
        function observe() {
          return (pending ??= collect().finally(() => {
            pending = undefined;
          }));
        }
        return {
          permissions: [read],
          services: {
            [output]: {
              ...PLATFORM_RESOURCE_USAGE_CONTRACT,
              methods: {
                snapshot: {
                  requiredPermissions: [read.id],
                  timeoutMs: 5500,
                  async call(
                    input,
                    { signal },
                  ): Promise<ResourceUsageSnapshot> {
                    empty.parse(input);
                    signal.throwIfAborted();
                    const snapshot = await observe();
                    signal.throwIfAborted();
                    return snapshot;
                  },
                },
              },
            },
          },
        };
      },
    }),
  };
}
