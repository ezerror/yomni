import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("shares SDK binding across published Node entries and formats while retaining each plugin identity", async () => {
  const sdk = fileURLToPath(
    new URL("../../../packages/plugin-sdk/dist/", import.meta.url),
  );
  const script = `
    import assert from "node:assert/strict";
    import { createRequire } from "node:module";
    import { pathToFileURL } from "node:url";
    import { join } from "node:path";
    const sdk = process.argv[1];
    const require = createRequire(pathToFileURL(join(sdk, "index.js")));
    const esm = await import(pathToFileURL(join(sdk, "index.js")));
    const common = require(join(sdk, "index.cjs"));
    const { agentSupportContributions } = await import(pathToFileURL(join(sdk, "agent-support-provider.js")));
    const commonProvider = require(join(sdk, "agent-support-provider.cjs"));
    assert.equal(esm.__bindPluginModule, common.__bindPluginModule);
    const controller = new AbortController();
    function host(pluginId) {
      return {
        pluginId, signal: controller.signal,
        lifetime: { revokedSignal: controller.signal },
        catalog: { list: () => [] },
        withCallPolicy: (_policy, invoke) => invoke(),
        command: (context) => {
          assert.equal(context.runId, "run");
          assert.equal(context.sessionId, "session");
          return { execute: async () => pluginId };
        },
      };
    }
    async function provider(pluginId, adapt) {
      const module = esm.__bindPluginModule({
        activate: (context) => adapt(context, { contextProviders: [{ provide: async () => {
          const first = await esm.yomni.command.execute("example.command", {});
          const second = await common.yomni.command.execute("example.command", {});
          return [{ owner: "ignored", id: "binding", text: first + ":" + second }];
        } }] }),
      });
      const value = await module.activate(host(pluginId));
      return value.services[pluginId + ".agent-support.context"].methods.collect;
    }
    const first = await provider("example.first", agentSupportContributions);
    const second = await provider("example.second", commonProvider.agentSupportContributions);
    const context = { caller: "example.consumer", callerAuthority: { available: () => true }, depth: 1, signal: controller.signal, sessionId: "session" };
    const input = { sessionId: "session", runId: "run", query: "binding", maxChars: 100 };
    assert.equal((await first.call(input, context))[0].text, "example.first:example.first");
    assert.equal((await second.call(input, context))[0].text, "example.second:example.second");
    assert.equal((await first.call(input, context))[0].text, "example.first:example.first");
    process.stdout.write("verified");
  `;
  const result = await promisify(execFile)(
    process.execPath,
    ["--input-type=module", "-e", script, sdk],
    {
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      timeout: 15000,
    },
  );
  expect(result.stdout).toBe("verified");
});
