import { z } from "zod";
import {
  CONVERSATION_RUNS_CONTRACT,
  CONVERSATION_INTERACTIONS_CONTRACT,
  type ConversationRunInteraction,
  type PluginServiceMethod,
  type PluginService,
  type ServiceHandle,
} from "@yomni/contracts";
import {
  ConversationRunBridge,
  RUN_EXECUTE,
  RUN_OBSERVE,
  RUN_RESPOND,
} from "./conversation-input";

type Method = (
  permission: string,
  call: PluginServiceMethod["call"],
) => PluginServiceMethod;
const response = z
  .object({
    sessionId: z.string().uuid(),
    runId: z.string().uuid().optional(),
    id: z.string().min(1),
    value: z.union([z.boolean(), z.string(), z.null()]),
  })
  .strict();

export function conversationInputServices(
  active: ConversationRunBridge,
  method: Method,
  questions: () => ServiceHandle | undefined,
): Record<string, PluginService> {
  return {
    "yomni.runs.conversations": {
      ...CONVERSATION_RUNS_CONTRACT,
      methods: {
        options: method(RUN_OBSERVE, (_input, context) =>
          active.options(context),
        ),
        start: method(RUN_EXECUTE, (input, context) =>
          active.submit(input, context),
        ),
        snapshot: method(RUN_OBSERVE, (input, context) =>
          active.snapshot(input, context),
        ),
        status: method(RUN_OBSERVE, (input, context) => active.status(input, context)),
        stop: method(RUN_RESPOND, (input, context) =>
          active.stop(input, context),
        ),
      },
    },
    "yomni.runs.interactions": {
      ...CONVERSATION_INTERACTIONS_CONTRACT,
      methods: {
        list: method(RUN_RESPOND, async (input, context) => {
          const { conversation, runId } = await active.owned(input, context);
          const approvals = await active.approvals(input, context);
          if (conversation.run?.runId !== runId) return [];
          const handle = questions();
          const items = handle
            ? ((await handle.call(
                "list",
                { sessionId: conversation.id, runId },
                {
                  ...(context.projectId
                    ? { projectId: context.projectId }
                    : {}),
                  sessionId: conversation.id,
                  signal: context.signal,
                },
              )) as ConversationRunInteraction[])
            : [];
          return [...approvals, ...items];
        }),
        respond: method(RUN_RESPOND, async (input, context) => {
          const value = response.parse(input);
          if (await active.respondApproval(value, context)) return;
          const { conversation, runId } = await active.owned(
            {
              sessionId: value.sessionId,
              ...(value.runId ? { runId: value.runId } : {}),
            },
            context,
          );
          if (conversation.run?.runId !== runId)
            throw new Error("The submitted run has been replaced");
          const handle = questions();
          if (!handle)
            throw new Error(
              "Enable the interaction provider before responding",
            );
          await handle.call(
            "respond",
            { ...value, runId },
            {
              ...(context.projectId ? { projectId: context.projectId } : {}),
              sessionId: conversation.id,
              signal: context.signal,
            },
          );
        }),
      },
    },
  };
}
