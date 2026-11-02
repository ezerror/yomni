import {
  CONVERSATION_RUNS_CONTRACT,
  CONVERSATION_INTERACTIONS_CONTRACT,
} from "@anypal/contracts";
import type { PluginSource } from "@anypal/plugin-host";
import type { RunExecutionOperations } from "@anypal/contracts/run-execution";
import {
  RUN_QUERY_METHODS,
  RUN_COMMAND_METHODS,
  RUN_CONTROL_METHODS,
  RUN_MANAGEMENT_METHODS,
} from "@anypal/contracts/run-execution";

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
    ["query", RUN_QUERY_METHODS, "pal.runs.read"],
    ["commands", RUN_COMMAND_METHODS, "pal.runs.execute"],
    ["control", RUN_CONTROL_METHODS, "pal.runs.interact"],
    ["management", RUN_MANAGEMENT_METHODS, "pal.runs.manage"],
  ] as const;
  const permissions = [
    ...new Set(groups.map(([, , permission]) => permission)),
  ].map((id) => ({ id, title: id, description: id, scope: "global" as const }));
  const external = externalInputs
    ? {
        "pal.runs.conversations": {
          ...CONVERSATION_RUNS_CONTRACT,
          methods: Object.fromEntries(
            [
              ["options", "pal.runs.read"],
              ["start", "pal.runs.execute"],
              ["snapshot", "pal.runs.read"],
              ["stop", "pal.runs.interact"],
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
        "pal.runs.interactions": {
          ...CONVERSATION_INTERACTIONS_CONTRACT,
          methods: Object.fromEntries(
            ["list", "respond"].map((name) => [
              name,
              {
                requiredPermissions: ["pal.runs.interact"],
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
      id: "pal.runs",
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
            `pal.runs.${group}`,
            { contract: `pal.runs.${group}`, apiVersion: 1 },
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
              `pal.runs.${group}`,
              {
                contract: `pal.runs.${group}`,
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
