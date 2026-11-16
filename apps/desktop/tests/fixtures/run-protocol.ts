import {
  CONVERSATION_RUNS_CONTRACT,
  CONVERSATION_INTERACTIONS_CONTRACT,
} from "@yomni/contracts";
import type { PluginSource } from "@yomni/plugin-host";
import type { RunExecutionOperations } from "@yomni/contracts/run-execution";
import {
  RUN_QUERY_METHODS,
  RUN_COMMAND_METHODS,
  RUN_CONTROL_METHODS,
  RUN_MANAGEMENT_METHODS,
} from "@yomni/contracts/run-execution";

type Operation<T> = T extends (...args: infer A) => infer R
  ? (...args: A) => Awaited<R> | Promise<Awaited<R>>
  : never;
type Operations = {
  [K in keyof RunExecutionOperations]?: Operation<RunExecutionOperations[K]>;
};
/** Public RPC protocol double for bridge tests. It owns no execution or persistence. */
export function runProtocolSource(
  operations: Operations = {},
  externalInputs = false,
): PluginSource {
  const groups = [
    ["query", RUN_QUERY_METHODS, "yomni.runs.read"],
    ["commands", RUN_COMMAND_METHODS, "yomni.runs.execute"],
    ["control", RUN_CONTROL_METHODS, "yomni.runs.interact"],
    ["management", RUN_MANAGEMENT_METHODS, "yomni.runs.manage"],
  ] as const;
  const permissions = [
    ...new Set(groups.map(([, , permission]) => permission)),
  ].map((id) => ({ id, title: id, description: id, scope: "global" as const }));
  const external = externalInputs
    ? {
        "yomni.runs.conversations": {
          ...CONVERSATION_RUNS_CONTRACT,
          methods: Object.fromEntries(
            [
              ["options", "yomni.runs.read"],
              ["start", "yomni.runs.execute"],
              ["snapshot", "yomni.runs.read"],
              ["stop", "yomni.runs.interact"],
            ].map(([name, permission]) => [
              name,
              {
                requiredPermissions: [permission],
                call: () => {
                  throw new Error(
                    "This declaration fixture does not execute external runs",
                  );
                },
              },
            ]),
          ),
        },
        "yomni.runs.interactions": {
          ...CONVERSATION_INTERACTIONS_CONTRACT,
          methods: Object.fromEntries(
            ["list", "respond"].map((name) => [
              name,
              {
                requiredPermissions: ["yomni.runs.interact"],
                call: () => {
                  throw new Error(
                    "This declaration fixture has no run interactions",
                  );
                },
              },
            ]),
          ),
        },
      }
    : {};
  return {
    manifest: {
      id: "yomni.runs",
      name: "Run protocol test double",
      apiVersion: 1,
      version: "1",
      main: "test.js",
      permissions: permissions.map((item) => item.id),
      contributions: ["permissions"],
      declarations: { provides: { permissions } },
      provides: {
        ...Object.fromEntries(
          groups.map(([group]) => [
            `yomni.runs.${group}`,
            { contract: `yomni.runs.${group}`, apiVersion: 1 },
          ]),
        ),
        ...Object.fromEntries(
          Object.entries(external).map(([id, service]) => [
            id,
            { contract: service.contract, apiVersion: service.apiVersion },
          ]),
        ),
      },
    },
    load: async () => ({
      activate: async () => ({
        permissions,
        services: {
          ...external,
          ...Object.fromEntries(
            groups.map(([group, names, permission]) => [
              `yomni.runs.${group}`,
              {
                contract: `yomni.runs.${group}`,
                apiVersion: 1,
                methods: Object.fromEntries(
                  names.map((name) => [
                    name,
                    {
                      requiredPermissions: [permission],
                      call: async (input: unknown) => {
                        const method = operations[name] as
                          | ((...args: unknown[]) => unknown)
                          | undefined;
                        if (!method)
                          throw new Error(
                            `Run protocol operation is not configured: ${name}`,
                          );
                        return method(...(input as { args: unknown[] }).args);
                      },
                    },
                  ]),
                ),
              },
            ]),
          ),
        },
      }),
    }),
  };
}
