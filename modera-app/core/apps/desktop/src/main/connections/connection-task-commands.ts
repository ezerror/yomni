import {
  CONNECTION_TASK_COMMAND_DEFINITIONS,
  type PluginCommandContribution,
} from "@modera/contracts";
import type {
  ConnectionTaskInput,
  ConnectionTaskResult,
  ToolContext,
} from "@modera/contracts";
import type { PluginRuntime } from "@modera/plugin-host";

export interface ConnectionTaskPort {
  list(): Promise<
    readonly {
      id: string;
      name: string;
      models: readonly string[];
      capabilities: readonly string[];
    }[]
  >;
  run(
    input: ConnectionTaskInput,
    context: ToolContext,
    owner?: string,
  ): Promise<ConnectionTaskResult>;
}

/** Authentication stays with the connection manager; callers receive task results only. */
export function registerConnectionTaskCommands(
  runtime: PluginRuntime,
  port: () => ConnectionTaskPort | undefined,
) {
  const lifetime = new AbortController();
  const handlers: Record<string, PluginCommandContribution["run"]> = {
    "pal.host.connections.list": async (_input, { context }) => {
      context.signal.throwIfAborted();
      const result = await port()?.list();
      context.signal.throwIfAborted();
      return result ?? [];
    },
    "pal.host.connections.run": async (input, { context, callers }) => {
      context.signal.throwIfAborted();
      const target = port();
      if (!target) throw new Error("Connection tasks unavailable");
      const result = await target.run(
        input as ConnectionTaskInput,
        context,
        callers?.at(-1),
      );
      context.signal.throwIfAborted();
      return result;
    },
  };
  const dispose = runtime.commands.register(
    "pal.host.connections",
    CONNECTION_TASK_COMMAND_DEFINITIONS.map((definition) => ({
      ...definition,
      run: handlers[definition.id]!,
    })),
    lifetime.signal,
    true,
  );
  return () => {
    lifetime.abort();
    dispose();
  };
}
