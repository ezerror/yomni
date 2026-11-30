import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { PluginContext } from "@yomni/contracts";
import type {
  ConversationRunInteraction,
  ConversationRunSnapshot,
} from "@yomni/contracts/plugin-conversation-runs";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import type { GroupInteraction, GroupMember } from "../shared/group-chat";
import type { AssistantServicePorts } from "./assistant-service";
import type { GroupChatPorts } from "./group-chat-service";

export function createGroupChatPorts(
  host: PluginContext,
  assistantPorts: AssistantServicePorts,
  members: () => readonly GroupMember[],
) {
  const workspaceRoot = resolve(host.storagePath!, "group-workspaces");
  const withinOwner = AsyncLocalStorage.snapshot();
  const scope = (sessionId: string) => ({ sessionId, signal: host.signal });
  const service = (alias: "groupRuns" | "groupInteractions") => {
    const handle = host.services?.[alias];
    if (!handle)
      throw new Error("Enable the run provider to use companion group chats.");
    return handle;
  };
  const createSession = async (groupId: string, title: string) => {
    const path = join(workspaceRoot, groupId, "workspace");
    await mkdir(path, { recursive: true });
    const binding = await assistantPorts.resources.register(path, title);
    const session = await assistantPorts.conversations.create(
      undefined,
      binding,
    );
    await assistantPorts.conversations.update(session.id, { title });
    return session.id;
  };
  const forWorkspace = (path: string | undefined) => {
    if (!path) return undefined;
    const [groupId, directory, ...rest] = relative(workspaceRoot, path).split(
      sep,
    );
    return groupId &&
      directory === "workspace" &&
      rest.length === 0 &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(groupId)
      ? groupId
      : undefined;
  };
  const details = async (
    item: ConversationRunInteraction,
    sessionId: string,
    runId: string,
  ): Promise<GroupInteraction> => {
    const catalog = host.services?.toolsCatalog;
    if (item.kind !== "approval" || !catalog) return item;
    try {
      const view = await new AgentToolsClient(
        { catalog },
        scope(sessionId),
      ).view({
        sessionId,
        callId: item.id,
        phase: "approval",
        locale: "en",
      });
      const tool = view.request.tool;
      if (view.context.runId !== runId || !tool) return item;
      const definition = host.catalog
        ?.list()
        .flatMap(({ manifest }) => manifest.tools ?? [])
        .find((definition) => definition.id === tool.name);
      const titles = definition && {
        en:
          definition.locales?.en?.title ??
          definition.locales?.["en-US"]?.title ??
          definition.title,
        zh:
          definition.locales?.["zh-CN"]?.title ??
          definition.locales?.zh?.title ??
          definition.title,
      };
      return {
        ...item,
        requestDetails: {
          toolName: tool.name,
          ...(titles ? { titles } : {}),
          ...(tool.input !== undefined ? { input: tool.input } : {}),
        },
      };
    } catch {
      return item;
    }
  };

  // The room owns the model run after the UI command returns. Bind to the
  // plugin's activation so that ending the command does not revoke its run.
  const ports: GroupChatPorts = {
    members,
    createSession: (groupId, title) =>
      withinOwner(createSession, groupId, title),
    start: (input) =>
      withinOwner(
        async () =>
          service("groupRuns").call(
            "start",
            input,
            scope(input.sessionId),
          ) as Promise<{ runId: string }>,
      ),
    snapshot: (sessionId, runId) =>
      withinOwner(
        async () =>
          service("groupRuns").call(
            "snapshot",
            { sessionId, ...(runId ? { runId } : {}) },
            scope(sessionId),
          ) as Promise<ConversationRunSnapshot>,
      ),
    interactions: (sessionId, runId) =>
      withinOwner(async () => {
        const pending = (await service("groupInteractions").call(
          "list",
          { sessionId, runId },
          scope(sessionId),
        )) as readonly ConversationRunInteraction[];
        return Promise.all(
          pending.map((item) => details(item, sessionId, runId)),
        );
      }),
    respond: (input) =>
      withinOwner(async () => {
        await service("groupInteractions").call(
          "respond",
          input,
          scope(input.sessionId),
        );
      }),
    stop: (sessionId, runId) =>
      withinOwner(async () => {
        await service("groupRuns").call(
          "stop",
          { sessionId, runId },
          scope(sessionId),
        );
      }),
  };
  return {
    ports,
    forWorkspace,
    workspaceSession(group: { id: string; name: string }): Promise<string> {
      return withinOwner(async () => {
        const sessions = await assistantPorts.conversations.list();
        const existing = sessions.find(
          (session) =>
            session.hidden &&
            !session.deletedAt &&
            !session.archived &&
            !session.projectId &&
            forWorkspace(session.workspaceBinding?.path) === group.id,
        );
        return existing?.id ?? createSession(group.id, group.name);
      });
    },
  };
}
