import { fileURLToPath } from "node:url";
import type { PluginRuntime, PluginSource } from "@yomni/plugin-host";
import type { ConversationService } from "../../src/main/services/conversation-service";
import {
  CONVERSATION_WORKFLOW_QUERY,
  CONVERSATION_WORKFLOW_WRITE,
  CONVERSATION_WORKFLOW_RUNS,
  CONVERSATION_WORKFLOW_QUEUE,
} from "@yomni/contracts/conversation-workflow";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import { desktopConversationClient } from "../../src/main/services/conversation-service";
import { localPluginSource } from "../../src/main/plugins/local-plugin-source";

/** The same real owners are installed into the runtime under test, never a second catalog. */
export async function conversationOwnerSources(
  options: { history?: boolean; views?: boolean } = {},
) {
  const names = [
    "conversations",
    "run-state",
    "conversation-workflow",
    ...(options.history || options.views ? ["history-search"] : []),
    ...(options.views
      ? ["workspaces", "conversation-workspaces", "conversation-views"]
      : []),
  ];
  return Promise.all(
    names.map((name) =>
      localPluginSource(
        fileURLToPath(new URL(`../../../../plugins/${name}`, import.meta.url)),
      ),
    ),
  );
}
export function connectConversationWorkflowClient(
  runtime: Pick<PluginRuntime, "services">,
) {
  const handle = (
    id: string,
    contract: { contract: string; apiVersion: number },
  ) =>
    runtime.services.hostHandle(
      {
        provider: "yomni.conversation-workflow",
        service: `yomni.conversation-workflow.${id}`,
      },
      contract,
    );
  return conversationWorkflowClient({
    query: handle("query", CONVERSATION_WORKFLOW_QUERY),
    write: handle("write", CONVERSATION_WORKFLOW_WRITE),
    runs: handle("runs", CONVERSATION_WORKFLOW_RUNS),
    queue: handle("queue", CONVERSATION_WORKFLOW_QUEUE),
  });
}
export function connectConversationClient(
  runtime: Pick<PluginRuntime, "services">,
) {
  return desktopConversationClient(connectConversationWorkflowClient(runtime));
}
export function conversationClientSource(
  ready: (client: ConversationService) => void,
): PluginSource {
  return {
    manifest: {
      id: "example.conversation-client",
      apiVersion: 1,
      name: "Conversation test client",
      version: "1",
      main: "test.js",
      permissions: [
        "yomni.conversation-workflow.read",
        "yomni.conversation-workflow.write",
      ],
      declarations: {},
      consumes: {
        query: { ...CONVERSATION_WORKFLOW_QUERY, autoBind: true },
        write: { ...CONVERSATION_WORKFLOW_WRITE, autoBind: true },
        runs: { ...CONVERSATION_WORKFLOW_RUNS, autoBind: true },
        queue: { ...CONVERSATION_WORKFLOW_QUEUE, autoBind: true },
      },
    },
    load: async () => ({
      activate: async (host) => {
        const handles = host.services!;
        ready(
          desktopConversationClient(
            conversationWorkflowClient({
              query: handles.query!,
              write: handles.write!,
              runs: handles.runs!,
              queue: handles.queue!,
            }),
          ),
        );
      },
    }),
  };
}
