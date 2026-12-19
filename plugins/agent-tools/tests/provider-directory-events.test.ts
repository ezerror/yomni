import { expect, it, vi } from "vitest";
import type { PluginContext } from "@yomni/contracts/plugin";
import { TOOL_PROVIDER_CONTRACT } from "@yomni/contracts/tool-provider";
import { ToolRegistry } from "@yomni/tool-runtime";
import { ToolAuthorizations } from "../src/authorizations";
import { ToolProviderDirectory } from "../src/provider-directory";

it("does not invalidate other sessions during bootstrap, but reports real catalog updates", async () => {
  const controller = new AbortController();
  const changed = vi.fn();
  const catalog = {
    revision: 1,
    list: () => [{
      manifest: { id: "example", version: "1.0.0", provides: { tools: TOOL_PROVIDER_CONTRACT } },
      enabled: catalog.revision === 1,
      available: true,
      generation: 1,
    }],
    async *changes() {
      await new Promise<void>(resolve => { notify = resolve; });
      yield catalog.revision;
    },
  };
  let notify!: () => void;
  const host = { signal: controller.signal, catalog, selectService: vi.fn() } as unknown as PluginContext;
  const authorizations = new ToolAuthorizations(host, () => ({ signal: host.signal, readOnly: true }));
  const directory = new ToolProviderDirectory(host, new ToolRegistry(), authorizations, changed);
  await directory.initialize();
  expect(changed).not.toHaveBeenCalled();
  catalog.revision++;
  notify();
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  directory.refresh();
  expect(changed).toHaveBeenCalledTimes(1);
  controller.abort();
});

it("records an empty first revision silently and still publishes real changes and recovery", async () => {
  const controller = new AbortController();
  const changed = vi.fn();
  const tool = {
    id: "read",
    title: "Read",
    description: "Read local data",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    requiredPermissions: [],
  };
  let result = { revision: "first", definitions: [] as typeof tool[] };
  const catalog = {
    revision: 1,
    list: () => [{
      manifest: {
        id: "example", version: "1.0.0", permissions: [],
        provides: { tools: TOOL_PROVIDER_CONTRACT },
      },
      enabled: true, available: true, generation: 1, grantedPermissions: [],
    }],
    async *changes() {},
  };
  const call = vi.fn(async () => result);
  const host = {
    signal: controller.signal, grantedPermissions: [], catalog,
    selectService: async () => ({ call }),
  } as unknown as PluginContext;
  const directory = new ToolProviderDirectory(
    host,
    new ToolRegistry(),
    new ToolAuthorizations(host, () => ({ signal: host.signal, readOnly: true })),
    changed,
  );
  await directory.initialize();
  const discover = () => directory.discover(controller.signal);
  await discover();
  await discover();
  expect(call).toHaveBeenCalledTimes(2);
  expect(directory.issues()).toEqual([]);
  expect(changed).not.toHaveBeenCalled();
  result = { revision: "second", definitions: [tool] };
  await discover();
  expect(directory.issues()).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(1);
  result = { ...result, revision: "third" };
  await discover();
  expect(changed).toHaveBeenCalledTimes(2);
  result = { revision: "fourth", definitions: [] };
  await discover();
  expect(changed).toHaveBeenCalledTimes(3);
  call.mockRejectedValueOnce(new Error("unavailable"));
  await discover();
  expect(directory.issues()).toHaveLength(1);
  const beforeRecovery = changed.mock.calls.length;
  await discover();
  expect(directory.issues()).toEqual([]);
  expect(changed).toHaveBeenCalledTimes(beforeRecovery + 1);
  await directory.close();
});
