import { uiDescriptorSlotId } from "@yomni/contracts";
import type { ConversationWorkflowSnapshot as Conversation } from "@yomni/contracts/conversation-workflow";
import type {
  PluginUiDescriptor,
  WorkspaceConversationResolutionResult,
} from "@yomni/contracts";
import type { WorkspaceModeEntry } from "@yomni/contracts/application-ui";
import type { ChatMessage } from "@yomni/contracts";

export interface ConversationRoute {
  readonly modeId: string;
  readonly contextKey?: string | undefined;
  readonly surface?:
    | {
        readonly descriptor: PluginUiDescriptor;
        readonly resource?: string | undefined;
      }
    | undefined;
}

export class ConversationRoutingError extends Error {
  constructor(readonly code: "unavailable" | "conflict" | "archived" | "message-unavailable") {
    super(`Conversation source ${code}`);
  }
}

export function resolveConversationMessageId(
  messages: readonly ChatMessage[],
  messageId: string,
  followReplacements: boolean,
): string | undefined {
  return messages.find(({ id }) => id === messageId)?.id ??
    (followReplacements
      ? messages.find((message) =>
          message.role === "user" && message.previousLinkIds?.includes(messageId),
        )?.id
      : undefined);
}

export function isConversationNavigationPending(
  navigation:
    | {
        readonly key: number;
        readonly target: { readonly type: string };
        readonly signal?: AbortSignal | undefined;
      }
    | undefined,
  completed: number | undefined,
): boolean {
  return (
    !!navigation &&
    navigation.target.type !== "settings" &&
    !navigation.signal?.aborted &&
    completed !== navigation.key
  );
}

async function bounded<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    operation
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

export function waitForConversationNavigation<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return bounded(
    operation,
    AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  );
}

function match(value: unknown): WorkspaceConversationResolutionResult {
  if (value === null) return null;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== "contextKey") ||
    ("contextKey" in value &&
      (typeof value.contextKey !== "string" ||
        !value.contextKey ||
        value.contextKey.length > 200))
  )
    throw new ConversationRoutingError("unavailable");
  return value as WorkspaceConversationResolutionResult;
}

/** Resolve existing provenance and plugin-owned maps without persisting another source field. */
export async function resolveConversationRoute(
  conversation: Conversation,
  entries: readonly WorkspaceModeEntry[],
  descriptors: readonly PluginUiDescriptor[],
  signal: AbortSignal,
): Promise<ConversationRoute> {
  signal.throwIfAborted();
  const source = conversation.scheduledSource;
  let surface: ConversationRoute["surface"];
  if (source) {
    if (source.projectId !== conversation.projectId)
      throw new ConversationRoutingError("unavailable");
    const header = descriptors.find(
      (item) =>
        item.owner === source.owner &&
        item.id === source.workbenchId &&
        uiDescriptorSlotId(item) === "yomni.app-conversations.header",
    );
    const panel = source.presentation?.panel;
    const panelDescriptor =
      panel &&
      descriptors.find(
        (item) =>
          item.owner === source.owner &&
          item.id === panel.id &&
          uiDescriptorSlotId(item) === "yomni.app-conversations.panels",
      );
    const workbench = descriptors.find(
      (item) =>
        item.owner === source.owner &&
        item.id === source.workbenchId &&
        uiDescriptorSlotId(item) === "yomni.app-conversations.workbenches",
    );
    if (
      source.conversationMode !== "native" &&
      !header &&
      !panelDescriptor &&
      !workbench
    )
      throw new ConversationRoutingError("unavailable");
    if (source.conversationMode !== "native")
      surface = header
        ? { descriptor: header }
        : panelDescriptor
          ? { descriptor: panelDescriptor, resource: panel!.resource }
          : { descriptor: workbench!, resource: source.taskId };
  }

  const projectModes = entries.filter(
    (entry) => entry.item.content.conversationSource === "project",
  );
  if (!source) {
    const candidates = entries.filter(
      (entry) =>
        entry.item.content.conversationSource !== "project" &&
        typeof entry.item.content.resolveConversation === "string",
    );
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const values = await Promise.allSettled(
      candidates.map(async (entry) => {
        const value = match(
          await bounded(
            entry.mount.invoke(entry.item, {
              command: String(entry.item.content.resolveConversation),
              readOnly: true,
              input: {
                ...(conversation.projectId
                  ? { projectId: conversation.projectId }
                  : {}),
                sessionId: conversation.id,
              },
            }),
            deadline,
          ),
        );
        return value === null ? null : { modeId: entry.item.id, ...value };
      }),
    );
    signal.throwIfAborted();
    if (values.some((value) => value.status === "rejected"))
      throw new ConversationRoutingError("unavailable");
    const claims = values.flatMap((value) =>
      value.status === "fulfilled" && value.value ? [value.value] : [],
    );
    if (claims.length > 1) throw new ConversationRoutingError("conflict");
    if (claims[0]) return claims[0];
  }
  if (projectModes.length !== 1)
    throw new ConversationRoutingError(
      projectModes.length ? "conflict" : "unavailable",
    );
  return { modeId: projectModes[0]!.item.id, ...(surface ? { surface } : {}) };
}

/** A single navigation lifetime, including serialized project selection and late completions. */
export class ConversationNavigation {
  private controller?: AbortController;
  private projectSelection: Promise<unknown> = Promise.resolve();
  private sequence = 0;
  begin() {
    this.controller?.abort(new Error("Conversation navigation superseded"));
    this.controller = new AbortController();
    return { id: ++this.sequence, signal: this.controller.signal };
  }
  cancel(): void {
    this.controller?.abort(new Error("Conversation navigation cancelled"));
  }
  selectProject<T>(
    signal: AbortSignal,
    operation: () => Promise<T>,
  ): Promise<T> {
    const task = this.projectSelection
      .catch(() => {})
      .then(() => {
        signal.throwIfAborted();
        return operation();
      });
    this.projectSelection = task;
    return task;
  }
}
