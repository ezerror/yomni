import { afterEach, expect, it, vi } from "vitest";
import {
  initialDockLayout,
  openTab,
  type DockNode,
} from "../src/features/panels/dock-layout";

afterEach(() => vi.unstubAllGlobals());

it("remaps only opted-in main tabs and their splits to fresh panel instances", async () => {
  vi.resetModules();
  storage();
  const { saveWorkspace, loadWorkspace } = await import("../src/features/panels/workspace-storage");
  const ids = ["left", "temporary", "right", "agent", "dock"];
  const tabs = ids.map((key) => ({
    key, instance: "old-" + key, sessionId: "s", id: "fixture.panel", title: "Panel", frontend: false,
    checkpoint: { version: 1, data: {}, ...(key !== "temporary" ? { reconnect: true as const } : {}) },
    transient: key === "agent",
  }));
  const pane = (key: string): DockNode => ({ kind: "pane", id: "old-" + key });
  await saveWorkspace("session", {
    version: 1, tabs, layout: ids.reduce((layout, key) => openTab(layout, key), initialDockLayout()),
    main: {
      ids: ids.slice(0, 4).map((key) => "old-" + key),
      splits: [{
        kind: "split", id: "split", axis: "vertical", ratio: 0.62, second: pane("right"),
        first: { kind: "split", id: "nested", axis: "horizontal", ratio: 0.5,
          first: pane("left"), second: pane("temporary") },
      }],
    },
  });
  const restored = await loadWorkspace("session");
  const [left, right] = ["left", "right"].map((key) => restored?.tabs.find((tab) => tab.key === key)?.instance);
  expect(left).toBeTruthy();
  expect(right).toBeTruthy();
  expect(restored?.main?.ids).toEqual([left, right]);
  expect(restored?.main?.splits).toMatchObject([{
    kind: "split", axis: "vertical", ratio: 0.62, first: { id: left }, second: { id: right },
  }]);
  expect(JSON.stringify(restored?.main)).not.toContain("old-");
  expect(restored?.tabs.map((tab) => tab.key)).toEqual(["left", "temporary", "right", "dock"]);
});

// Exercise the persistence boundary without a browser dependency in the unit suite.
function storage() {
  const values = new Map<string, unknown>();
  const database = {
    transaction() {
      const transaction = {
        oncomplete: undefined as (() => void) | undefined,
        objectStore: () => ({
          put(value: unknown, key: string) {
            values.set(key, structuredClone(value));
            queueMicrotask(() => transaction.oncomplete?.());
            return { result: key };
          },
          get(key: string) {
            const request = {
              result: structuredClone(values.get(key)),
              onsuccess: undefined as (() => void) | undefined,
            };
            queueMicrotask(() => {
              request.onsuccess?.();
              queueMicrotask(() => transaction.oncomplete?.());
            });
            return request;
          },
          delete(key: string) {
            values.delete(key);
          },
        }),
      };
      return transaction;
    },
  };
  vi.stubGlobal("indexedDB", {
    open() {
      const request = {
        result: database,
        onsuccess: undefined as (() => void) | undefined,
      };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });
}

it("restores every persisted tab and nested pane without a count or split-depth quota", async () => {
  vi.resetModules();
  storage();
  const { saveWorkspace, loadWorkspace } = await import(
    "../src/features/panels/workspace-storage"
  );
  const tabs = Array.from({ length: 144 }, (_, index) => ({
    key: `tab-${index}`,
    id: "fixture.panel",
    title: `Panel ${index}`,
    sessionId: "session",
    frontend: true,
    nativeSurfaceId: `runtime-${index}`,
    instance: `instance-${index}`,
    checkpoint: { version: 1, data: { index } },
  }));
  const layout = initialDockLayout();
  let tree: DockNode = { kind: "pane", id: "pane-0" };
  layout.paneTabs = { "pane-0": tabs.slice(0, 132).map((tab) => tab.key) };
  layout.activeTabs = { "pane-0": "tab-131" };
  for (let index = 1; index <= 12; index++) {
    const pane = `pane-${index}`;
    layout.paneTabs[pane] = [`tab-${131 + index}`];
    layout.activeTabs[pane] = `tab-${131 + index}`;
    tree = {
      kind: "split",
      id: `split-${index}`,
      axis: "vertical",
      ratio: 0.5,
      first: tree,
      second: { kind: "pane", id: pane },
    };
  }
  layout.regions.right = tree;
  layout.focusedPane = "pane-0";
  await saveWorkspace("session", { version: 1, tabs, layout });
  const restored = await loadWorkspace("session");
  expect(restored?.tabs.map((tab) => tab.key)).toEqual(
    tabs.map((tab) => tab.key),
  );
  expect(restored?.layout.regions.right).toEqual(tree);
  expect(restored?.layout.paneTabs).toEqual(layout.paneTabs);
  expect(restored?.layout.activeTabs).toEqual(layout.activeTabs);
  expect(restored?.layout.focusedPane).toBe("pane-0");
  expect(
    restored?.tabs.every(
      (tab) =>
        !tab.nativeSurfaceId &&
        tab.restored &&
        tab.instance !==
          tabs.find((original) => original.key === tab.key)?.instance,
    ),
  ).toBe(true);
  expect(restored?.tabs.at(-1)?.checkpoint).toEqual(tabs.at(-1)?.checkpoint);
});

it("moves the draft layout and removes the old checkpoint", async () => {
  vi.resetModules();
  storage();
  const { saveWorkspace, loadWorkspace } = await import(
    "../src/features/panels/workspace-storage"
  );
  const layout = initialDockLayout();
  layout.visible.right = true;
  await saveWorkspace("draft", { version: 1, tabs: [], layout });

  await saveWorkspace("new-session", { version: 1, tabs: [], layout }, "draft");

  expect((await loadWorkspace("new-session"))?.layout.visible.right).toBe(true);
  expect(await loadWorkspace("draft")).toBeUndefined();
});

it("restores the last selected file without replaying a path-only reveal", async () => {
  vi.resetModules();
  storage();
  const { saveWorkspace, loadWorkspace } = await import(
    "../src/features/panels/workspace-storage"
  );
  const path = "alpha/index.txt";
  const checkpoint = { version: 1, data: { selected: "beta/index.txt" } };
  const located = JSON.stringify({ path, line: 2, navigationId: "line" });
  await saveWorkspace("session", {
    version: 1,
    layout: openTab(openTab(initialDockLayout(), "file"), "line"),
    tabs: [
      {
        key: "file",
        id: "fixture.panel",
        title: "File",
        sessionId: "session",
        frontend: true,
        resource: JSON.stringify({ path, navigationId: "reveal" }),
        checkpoint,
      },
      {
        key: "line",
        id: "fixture.panel",
        title: "Located file",
        sessionId: "session",
        frontend: true,
        resource: located,
      },
    ],
  });
  const restored = await loadWorkspace("session");
  expect(restored?.tabs[0]).toMatchObject({ resource: JSON.stringify({ path }), checkpoint });
  expect(restored?.tabs[1]?.resource).toBe(located);
});
