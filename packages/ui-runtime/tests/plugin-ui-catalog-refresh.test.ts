import { expect, it, vi } from "vitest";
import {
  createCatalogRefresh,
  scopedUiSession,
} from "../src/features/plugin-ui/catalog-refresh";

it("never combines a new project with the previous project's conversation", () => {
  const conversation = { id: "session-a", projectId: "a" };
  expect(scopedUiSession("a", conversation)).toBe("session-a");
  expect(scopedUiSession("b", conversation)).toBe("");
  expect(scopedUiSession("b", { id: "session-b", projectId: "b" })).toBe(
    "session-b",
  );
  expect(scopedUiSession("b", null)).toBe("");
  expect(scopedUiSession("", { id: "standalone" })).toBe("standalone");
  expect(scopedUiSession("a", { id: "standalone" })).toBe("");
  expect(scopedUiSession("", conversation)).toBe("");
});
it("keeps the existing UI catalog when a request fails and retries it independently of tools", async () => {
  vi.useFakeTimers();
  const ui = vi.fn(),
    tools = vi.fn(),
    error = vi.fn();
  const loadUi = vi
    .fn()
    .mockResolvedValueOnce(["panel"])
    .mockRejectedValueOnce(new Error("temporary"))
    .mockResolvedValueOnce(["panel", "other"]);
  const catalog = createCatalogRefresh({
    loadUi,
    loadTools: async () => {
      throw new Error("tools failed");
    },
    ui,
    tools,
    error,
  });
  try {
    catalog.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(ui).toHaveBeenLastCalledWith(["panel"]);
    catalog.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(ui).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining("Retry"));
    await vi.advanceTimersByTimeAsync(250);
    expect(ui).toHaveBeenLastCalledWith(["panel", "other"]);
    expect(error).toHaveBeenLastCalledWith("");
    expect(tools).not.toHaveBeenCalled();
  } finally {
    catalog.dispose();
    vi.useRealTimers();
  }
});
it("discards late responses after scope disposal and bounds retries while accepting real empty lists", async () => {
  vi.useFakeTimers();
  const ui = vi.fn();
  let complete!: (value: string[]) => void;
  const pending = createCatalogRefresh({
    loadUi: () =>
      new Promise<string[]>((resolve) => {
        complete = resolve;
      }),
    loadTools: async () => [],
    ui,
    tools: vi.fn(),
    error: vi.fn(),
  });
  pending.refresh();
  pending.dispose();
  complete(["old-project"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(ui).not.toHaveBeenCalled();
  const loadUi = vi.fn().mockRejectedValue(new Error("offline"));
  const catalog = createCatalogRefresh({
    loadUi,
    loadTools: async () => [],
    ui,
    tools: vi.fn(),
    error: vi.fn(),
  });
  try {
    catalog.refresh();
    await vi.runAllTimersAsync();
    expect(loadUi).toHaveBeenCalledTimes(4);
    loadUi.mockResolvedValue([]);
    catalog.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(ui).toHaveBeenLastCalledWith([]);
  } finally {
    catalog.dispose();
    vi.useRealTimers();
  }
});

it("keeps pending tool metadata independent from UI refreshes and retries only missing tools", async () => {
  let complete!: (value: string[]) => void;
  const loadTools = vi.fn().mockImplementationOnce(
    () =>
      new Promise<string[]>((resolve) => {
        complete = resolve;
      }),
  );
  const tools = vi.fn();
  const catalog = createCatalogRefresh({
    loadUi: async () => [],
    loadTools,
    tools,
    ui: vi.fn(),
    error: vi.fn(),
  });
  try {
    catalog.refresh();
    catalog.refreshUi();
    catalog.ensureTools();
    expect(loadTools).toHaveBeenCalledTimes(1);
    complete(["ready"]);
    await vi.waitFor(() => expect(tools).toHaveBeenLastCalledWith(["ready"]));
    catalog.ensureTools();
    expect(loadTools).toHaveBeenCalledTimes(1);
    loadTools.mockRejectedValueOnce(new Error("temporary"));
    catalog.refreshTools();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    loadTools.mockResolvedValueOnce(["recovered"]);
    catalog.ensureTools();
    await vi.waitFor(() =>
      expect(tools).toHaveBeenLastCalledWith(["recovered"]),
    );
  } finally {
    catalog.dispose();
  }
});

it("coalesces UI and tool bursts independently and applies only the latest snapshots", async () => {
  let oldUi!: (value: string[]) => void, oldTools!: (value: string[]) => void;
  let latestUi!: (value: string[]) => void,
    latestTools!: (value: string[]) => void;
  const loadUi = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          oldUi = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          latestUi = resolve;
        }),
    );
  const loadTools = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          oldTools = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          latestTools = resolve;
        }),
    );
  const ui = vi.fn(),
    tools = vi.fn();
  const catalog = createCatalogRefresh({
    loadUi,
    loadTools,
    ui,
    tools,
    error: vi.fn(),
  });
  try {
    catalog.refresh();
    for (let index = 0; index < 30; ++index) catalog.refresh();
    catalog.ensureTools();
    expect(loadUi).toHaveBeenCalledTimes(1);
    expect(loadTools).toHaveBeenCalledTimes(1);
    oldUi(["stale-ui"]);
    oldTools(["stale-tools"]);
    for (let turn = 0; turn < 8; ++turn) await Promise.resolve();
    expect(loadUi).toHaveBeenCalledTimes(2);
    expect(loadTools).toHaveBeenCalledTimes(2);
    expect(ui).not.toHaveBeenCalled();
    expect(tools).not.toHaveBeenCalled();
    latestUi(["ui"]);
    for (let turn = 0; turn < 8; ++turn) await Promise.resolve();
    expect(ui).toHaveBeenLastCalledWith(["ui"]);
    expect(tools).not.toHaveBeenCalled();
    latestTools(["tools"]);
    for (let turn = 0; turn < 8; ++turn) await Promise.resolve();
    catalog.ensureTools();
    expect(tools).toHaveBeenLastCalledWith(["tools"]);
    expect(loadTools).toHaveBeenCalledTimes(2);
  } finally {
    catalog.dispose();
  }
});
