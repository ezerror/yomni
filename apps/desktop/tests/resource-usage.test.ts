import { describe, expect, it } from "vitest";
import {
  unixProcessRows,
  windowsProcessRows,
  type ProcessReading,
  type ProcessSample,
} from "../src/main/platform/resource-process-sampler";
import {
  attributeResources,
  resourceUsageSource,
} from "../src/main/platform/resource-usage-source";
import {
  PLATFORM_RESOURCE_USAGE_READ,
  type ResourceProcessEntry,
  type ResourceUsageSnapshot,
} from "@yomni/contracts/resource-usage";

describe("native resource usage", () => {
  it("parses native process measurements and keeps missing values unknown", () => {
    expect(
      windowsProcessRows(
        "42\t30\t1796136757626\t5000000\t7000000\t8192\r\n43\t42\t1796136757626\t\t\t0\r\n",
      ),
    ).toEqual([
      {
        pid: 42,
        parentPid: 30,
        startedAt: 1796136757626,
        cpuSeconds: 1.2,
        memoryBytes: 8192,
      },
      { pid: 43, parentPid: 42, startedAt: 1796136757626, memoryBytes: 0 },
    ]);
    const date = "Tue Dec  1 18:15:57 2026";
    expect(unixProcessRows(`42 30 5000 1-00:01:10.25 ${date}`)).toEqual([
      {
        pid: 42,
        parentPid: 30,
        startedAt: Date.parse(date),
        cpuSeconds: 86470.25,
        memoryBytes: 5120000,
      },
    ]);
  });

  const reading = (
    pid: number,
    parentPid: number,
    cpuSeconds: number,
    startedAt = pid,
  ): ProcessReading => ({
    pid,
    parentPid,
    cpuSeconds,
    startedAt,
    memoryBytes: 1024,
  });

  it("attributes owned process trees once and omits unrelated, remote and collector measurements", () => {
    const processes = [
      reading(1, 0, 2),
      reading(2, 1, 2),
      reading(3, 1, 2),
      reading(4, 3, 2),
      reading(5, 4, 2),
      reading(6, 9, 2, 11),
      reading(7, 1, 2),
      reading(9, 0, 2),
      reading(12, 0, 2),
      reading(13, 12, 2),
    ];
    const entries: ResourceProcessEntry[] = [
      { id: "shell", kind: "terminal", pid: 3, hostOwned: true },
      {
        id: "scoped-run",
        kind: "agent",
        pids: [4],
        sessionId: "run",
        projectId: "project",
      },
      { id: "foreign", kind: "agent", pid: 6 },
      { id: "ssh", kind: "terminal", pid: 2, remote: true },
      { id: "host-pty", kind: "terminal", pid: 12, hostOwned: true },
    ];
    const attributed = attributeResources(
      1,
      [],
      entries,
      {
        observedAt: 3000,
        processes,
        collectorPid: 7,
      },
      {
        observedAt: 1000,
        processes: processes.map((row) => ({ ...row, cpuSeconds: 1 })),
      },
    );
    expect(attributed).toEqual({
      application: {
        id: "application",
        kind: "application",
        cpuPercent: 100,
        memoryBytes: 2048,
      },
      processes: [
        { id: "shell", kind: "terminal", cpuPercent: 50, memoryBytes: 1024 },
        {
          id: "scoped-run",
          kind: "agent",
          sessionId: "run",
          projectId: "project",
          cpuPercent: 100,
          memoryBytes: 2048,
        },
        { id: "foreign", kind: "agent" },
        { id: "ssh", kind: "terminal", remote: true },
        {
          id: "host-pty",
          kind: "terminal",
          cpuPercent: 100,
          memoryBytes: 2048,
        },
      ],
    });
  });

  it("does not calculate CPU across a reused pid or use a new process as an old parent", () => {
    const attributed = attributeResources(
      1,
      [],
      [{ id: "run", kind: "agent", pid: 4 }],
      {
        observedAt: 3000,
        processes: [
          reading(1, 0, 2),
          reading(3, 1, 2, 30),
          reading(4, 3, 500, 20),
        ],
      },
      {
        observedAt: 1000,
        processes: [
          reading(1, 0, 1),
          reading(3, 1, 1, 12),
          reading(4, 3, 10, 13),
        ],
      },
    );
    expect(attributed.application).toEqual({
      id: "application",
      kind: "application",
      memoryBytes: 2048,
    });
    expect(attributed.processes).toEqual([{ id: "run", kind: "agent" }]);
  });

  async function historyReader(
    sample: () => Promise<ProcessSample>,
    processInventory: () => readonly ResourceProcessEntry[] = () => [],
  ) {
    const source = resourceUsageSource({
      sample,
      processInventory,
      applicationMetrics: () => [],
    });
    const signal = new AbortController().signal;
    const activation = await (
      await source.load()
    ).activate({ signal } as never);
    const method =
      activation?.services?.["yomni.platform.resource-usage.measurements"]
        ?.methods?.snapshot;
    return async () =>
      (await method!.call({}, { signal } as never)) as ResourceUsageSnapshot;
  }

  it("records one point per native observation and skips unmeasured workspaces", async () => {
    const terminalPid = process.pid + 1;
    const workspace = { projectId: "project", workspacePath: "/workspace" };
    let attached = true;
    let observedAt = 1000;
    let memoryBytes: number | undefined = 2048;
    let samplingFailed = false;
    let reads = 0;
    const snapshot = await historyReader(
      async () => {
        reads++;
        if (samplingFailed) throw new Error("process enumeration unavailable");
        const { memoryBytes: _omitted, ...terminal } = reading(
          terminalPid,
          process.pid,
          1,
        );
        return {
          observedAt,
          processes: [
            reading(process.pid, 0, 1),
            ...(attached
              ? [
                  {
                    ...terminal,
                    ...(memoryBytes === undefined ? {} : { memoryBytes }),
                  },
                ]
              : []),
          ],
        };
      },
      () => [
        ...(attached
          ? [
              {
                id: "terminal",
                kind: "terminal" as const,
                pid: terminalPid,
                ...workspace,
              },
            ]
          : []),
        { id: "ssh", kind: "terminal", remote: true, projectId: "remote" },
      ],
    );
    const [first, concurrent] = await Promise.all([snapshot(), snapshot()]);
    expect(reads).toBe(1);
    expect(first.history).toEqual({
      application: [1024],
      workspaces: [{ ...workspace, memoryBytes: [2048] }],
    });
    expect(concurrent.history).toEqual(first.history);

    expect((await snapshot()).history).toEqual(first.history);
    samplingFailed = true;
    expect((await snapshot()).history).toEqual(first.history);
    samplingFailed = false;
    observedAt += 1000;
    memoryBytes = undefined;
    expect((await snapshot()).history?.workspaces).toEqual(
      first.history?.workspaces,
    );

    observedAt += 1000;
    memoryBytes = 0;
    expect((await snapshot()).history?.workspaces).toEqual([
      { ...workspace, memoryBytes: [2048, 0] },
    ]);
    expect(first.history?.workspaces[0]?.memoryBytes).toEqual([2048]);
    observedAt += 1000;
    attached = false;
    expect((await snapshot()).history?.workspaces).toEqual([]);
  });

  it("keeps at most 60 points and clears history after idle time", async () => {
    let observedAt = 0;
    let memoryBytes = 0;
    const snapshot = await historyReader(async () => ({
      observedAt,
      processes: [{ ...reading(process.pid, 0, 1), memoryBytes }],
    }));

    for (let point = 1; point <= 61; point++) {
      observedAt += 1000;
      memoryBytes = point;
      await snapshot();
    }
    observedAt += 1000;
    memoryBytes = 62;
    expect((await snapshot()).history?.application).toEqual(
      Array.from({ length: 60 }, (_, index) => index + 3),
    );

    observedAt += 10 * 60 * 1000;
    memoryBytes = 100;
    expect((await snapshot()).history?.application).toEqual([100]);
  });

  it("requires a declared read grant and accepts no process selection input", async () => {
    const source = resourceUsageSource({
      processInventory: () => [],
      applicationMetrics: () => [],
    });
    const activation = await (
      await source.load()
    ).activate({
      signal: new AbortController().signal,
    } as never);
    const method =
      activation?.services?.["yomni.platform.resource-usage.measurements"]
        ?.methods?.snapshot;
    expect(method?.requiredPermissions).toEqual([PLATFORM_RESOURCE_USAGE_READ]);
    expect(method?.stream).toBeUndefined();
    await expect(method!.call({ pid: 1 }, {} as never)).rejects.toThrow();
  });
});
