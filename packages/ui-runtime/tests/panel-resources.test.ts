import { expect, it, vi } from "vitest";
import { panelResources } from "../src/features/plugin-ui/panel-resources";

const scope = { account: "one", projectId: "p", owner: "a", id: "tool", revision: 1 };

it("binds leases to admitted ports and releases only the last reference", () => {
  const window = {};
  const a = panelResources(window, scope);
  const b = panelResources(window, { ...scope });
  const dispose = vi.fn();
  const create = vi.fn(() => ({ value: {}, dispose }));
  const first = a.api.acquire("worker", create);
  const second = b.api.acquire("worker", create);
  expect(first.value).toBe(second.value);
  expect(create).toHaveBeenCalledOnce();
  a.close();
  first.release();
  expect(dispose).not.toHaveBeenCalled();
  expect(() => a.api.acquire("worker", create)).toThrow("Closed panel");
  second.release();
  second.release();
  expect(dispose).toHaveBeenCalledOnce();
  expect(b.api.acquire("worker", create).value).not.toBe(first.value);
  b.close();
  expect(dispose).toHaveBeenCalledTimes(2);
});

it("isolates windows, accounts, providers, projects, revisions and names", () => {
  const window = {};
  const ports = [panelResources(window, scope), panelResources({}, scope),
    ...[{ owner: "b" }, { account: "two" }, { id: "tool2" }, { revision: 2 }, { projectId: "q" }]
      .map(change => panelResources(window, { ...scope, ...change }))];
  const create = () => ({ value: {}, dispose() {} });
  const values = ports.map(port => port.api.acquire("worker", create).value);
  values.push(ports[0]!.api.acquire("different", create).value);
  expect(new Set(values).size).toBe(values.length);
  for (const port of ports) port.close();
});

it("recovers after factory failures", () => {
  const port = panelResources({}, scope);
  expect(() => port.api.acquire("worker", () => { throw new Error("offline"); })).toThrow("offline");
  expect(port.api.acquire("worker", () => ({ value: 1, dispose() {} })).value).toBe(1);
  port.close();
});

it("transfers a provisional worker lease only to a live port of the same project", () => {
  const window = {};
  const preparing = panelResources(window, scope);
  const live = panelResources(window, scope);
  const other = panelResources(window, { ...scope, projectId: "another" });
  const dispose = vi.fn();
  const create = vi.fn(() => ({ value: {}, dispose }));
  preparing.api.acquire("lane", create);
  expect(live.hasLiveResources()).toBe(true);
  expect(other.hasLiveResources()).toBe(false);
  live.api.acquire("lane", create);
  preparing.close();
  expect(dispose).not.toHaveBeenCalled();
  live.close();
  expect(dispose).toHaveBeenCalledOnce();
  expect(live.hasLiveResources()).toBe(false);
});
