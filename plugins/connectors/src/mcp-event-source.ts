import { z } from "zod";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { CONNECTOR_EVENTS_CONTRACT } from "@yomni/contracts/connectors-entry";
import type {
  PluginService,
  PluginServiceMethod,
} from "@yomni/contracts/plugin";
import type { ConnectorsOwner } from "./owner";

const read = "yomni.connectors.read";
const connector = z.object({ id: z.string().min(1).max(200) });
const selection = connector.extend({
  name: z.string().min(1).max(256),
  arguments: z.record(z.unknown()),
});

export function mcpEventSource(owner: ConnectorsOwner): PluginService {
  const method = (call: PluginServiceMethod["call"]): PluginServiceMethod => ({
    requiredPermissions: [read],
    call(input, context) {
      assertServiceCallPermissions(context, [read], { readOnly: true });
      if (!context.projectId)
        throw new Error("Open a project before configuring MCP events.");
      return call(input, context);
    },
  });
  return {
    ...CONNECTOR_EVENTS_CONTRACT,
    methods: {
      sources: method((input, context) => {
        z.object({}).strict().parse(input);
        return owner.eventSources(context.projectId!);
      }),
      list: method((input, context) =>
        owner.eventTypes(
          connector.strict().parse(input).id,
          context.projectId!,
          context.signal,
        ),
      ),
      validate: method((input, context) =>
        owner.validateEvent(
          selection.strict().parse(input),
          context.projectId!,
          context.signal,
        ),
      ),
      stream: method(async (input, context) => {
        const value = selection
          .extend({
            cursor: z.string().max(8192).nullable(),
            lifetime: z.instanceof(AbortSignal),
          })
          .strict()
          .parse(input);
        return owner.openEventStream(
          value,
          context.projectId!,
          AbortSignal.any([
            value.lifetime,
            ...(context.ownerSignal ? [context.ownerSignal] : []),
            ...(context.authorizationSignal
              ? [context.authorizationSignal]
              : []),
          ]),
        );
      }),
    },
  };
}
