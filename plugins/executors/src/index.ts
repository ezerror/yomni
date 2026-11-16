import { z } from "zod";
import type {
  PluginModule,
  PluginPermissionDefinition,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import {
  EXECUTOR_CATALOG_CONTRACT,
  EXECUTOR_READ_PERMISSION,
} from "@yomni/contracts";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { ExecutorCatalog } from "./owner";
import manifest from "../yomni-manifest.json";

const scopeInput = z.object({
  projectId: z.string().min(1).max(200).optional(),
  sessionId: z.string().min(1).max(200).optional(),
});
function scope(input: z.infer<typeof scopeInput>, context: ServiceCallContext) {
  if (
    (context.projectId && context.projectId !== input.projectId) ||
    (input.sessionId && input.sessionId !== context.sessionId)
  )
    throw new Error("Use the agent catalog bound to this conversation");
  return {
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    signal: context.signal,
  };
}
export const activate: PluginModule["activate"] = async (host) => {
  const owner = new ExecutorCatalog(host);
  return {
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      "yomni.executors.catalog": {
        ...EXECUTOR_CATALOG_CONTRACT,
        events: {
          changed: {
            requiredPermissions: [EXECUTOR_READ_PERMISSION],
            subscribe: (emit, context) => {
              assertServiceCallPermissions(
                context,
                [EXECUTOR_READ_PERMISSION],
                {
                  readOnly: true,
                },
              );
              return owner.subscribe(emit, {
                ...(context.projectId ? { projectId: context.projectId } : {}),
                ...(context.sessionId ? { sessionId: context.sessionId } : {}),
                signal: context.signal,
              });
            },
          },
        },
        methods: {
          list: {
            requiredPermissions: [EXECUTOR_READ_PERMISSION],
            call: async (input, context) => {
              assertServiceCallPermissions(
                context,
                [EXECUTOR_READ_PERMISSION],
                { readOnly: true },
              );
              return owner.list(
                scope(scopeInput.strict().parse(input), context),
              );
            },
          },
          resolve: {
            requiredPermissions: [EXECUTOR_READ_PERMISSION],
            call: async (input, context) => {
              assertServiceCallPermissions(
                context,
                [EXECUTOR_READ_PERMISSION],
                { readOnly: true },
              );
              const value = scopeInput
                .extend({
                  reference: z
                    .object({
                      source: z.string().min(1).max(200),
                      id: z.string().min(1).max(64),
                    })
                    .strict(),
                })
                .strict()
                .parse(input);
              return owner.resolve(value.reference, scope(value, context));
            },
          },
        },
      },
    },
  };
};
