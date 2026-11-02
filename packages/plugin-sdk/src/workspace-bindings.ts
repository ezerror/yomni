import type { ServiceHandle, ServiceCallScope } from "@anypal/contracts/plugin";
import type {
  WorkspaceBindingSnapshot,
  ConversationWorkspaceBinding,
} from "@anypal/contracts/workspace-bindings";
export * from "@anypal/contracts/workspace-bindings";
export interface ConversationWorkspaceContext {
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly path?: string;
  readonly source: "project" | "session" | "resource" | "task";
}
/** Conversation coordination consumes ordinary owners; directory ownership stays with resource providers. */
export class ConversationWorkspaceClient {
  constructor(private readonly handle: ServiceHandle) {}
  ensure(
    input: { projectId?: string; sessionId: string },
    scope?: ServiceCallScope,
  ): Promise<ConversationWorkspaceBinding> {
    return this.handle.call(
      "ensure",
      input,
      scope,
    ) as Promise<ConversationWorkspaceBinding>;
  }
  resolveBinding(
    _projectId: string | undefined,
    resourceId: string,
    savedPath: string,
  ): Promise<string> {
    return this.handle.call("resolve", {
      resourceId,
      path: savedPath,
    }) as Promise<string>;
  }
  context(
    input: { projectId?: string; sessionId?: string },
    scope?: ServiceCallScope,
  ): Promise<ConversationWorkspaceContext> {
    return this.handle.call(
      "context",
      input,
      scope,
    ) as Promise<ConversationWorkspaceContext>;
  }
  snapshot(
    projectId: string | undefined,
    paths: readonly string[],
    sessionId?: string,
  ): Promise<WorkspaceBindingSnapshot> {
    return this.handle.call("snapshot", {
      ...(projectId ? { projectId } : {}),
      paths,
      ...(sessionId ? { sessionId } : {}),
    }) as Promise<WorkspaceBindingSnapshot>;
  }
  bind(
    projectId: string | undefined,
    sessionId: string,
    resource?: ConversationWorkspaceBinding,
  ): Promise<void> {
    return this.handle.call("bind", {
      ...(projectId ? { projectId } : {}),
      sessionId,
      resource: resource ?? null,
    }) as Promise<void>;
  }
  createConversation(
    projectId: string | undefined,
    resource: ConversationWorkspaceBinding,
  ): Promise<{ sessionId: string }> {
    return this.handle.call("createConversation", {
      ...(projectId ? { projectId } : {}),
      resource,
    }) as Promise<{ sessionId: string }>;
  }
}
