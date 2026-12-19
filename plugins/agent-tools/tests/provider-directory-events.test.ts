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
