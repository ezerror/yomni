import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import { ToolRegistry } from "@modera/agent-host";
import { localPluginSource } from "./local-plugin-source";

// This process is crash isolation for explicitly trusted Node code, not a sandbox.
process.once(
  "message",
  async (input: { artifact: string; digest: string; storage: string }) => {
    let runtime: PluginRuntime | undefined;
    let failure: string | undefined;
    try {
      const source = await localPluginSource(input.artifact, {
        revision: input.digest,
      });
      const id = source.manifest.id;
      runtime = new PluginRuntime(
        new ToolRegistry(),
        () => true,
        async () => input.storage,
        () => {},
        () => ({
          read: async () => ({
            revision: 0,
            values: Object.fromEntries(
              Object.entries(source.manifest.config ?? {}).map(
                ([key, field]) => [key, field.default],
              ),
            ),
            inherited: {},
            overrides: {},
            sources: {},
          }),
        }),
      );
      runtime.add(source);
      await runtime.reconcile(new Set([id]));
      const item = runtime.list()[0];
      if (item?.state !== "active")
        throw new Error(item?.error ?? "Preview activation failed");
    } catch (error) {
      failure = String(error).slice(0, 4000);
    }
    try {
      await runtime?.close();
    } catch (error) {
      failure = String(error).slice(0, 4000);
    }
    const stopped = runtime?.list()[0];
    if (stopped?.state === "error")
      failure ??= stopped.error ?? "Preview deactivation failed";
    process.send?.(
      { passed: !failure, ...(failure ? { detail: failure } : {}) },
      () => process.exit(0),
    );
  },
);
