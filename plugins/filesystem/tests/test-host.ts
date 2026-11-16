import type { PluginContext, PluginModule } from "@yomni/contracts";
import type { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";

interface FileCommandTestHost {
  commands: { execute(id: string, input: unknown): Promise<unknown> };
  activate(
    activate: PluginModule["activate"],
    options: Partial<PluginContext> & {
      storagePath: string;
      signal: AbortSignal;
      readDirectories?: string[];
    },
  ): Promise<{ client: AgentToolsClient; close(): Promise<void> }>;
}

/** Supplied only by the desktop integration harness, using the public command contract. */
export function fileCommandTestHost(): FileCommandTestHost {
  const provider = (globalThis as Record<symbol, unknown>)[
    Symbol.for("yomni.test.file-command-provider")
  ];
  if (!provider)
    throw new Error(
      "This integration test requires the Yomni file command test provider. Run npm test for the full suite, or npm run test:unit for standalone tests.",
    );
  return provider as FileCommandTestHost;
}
