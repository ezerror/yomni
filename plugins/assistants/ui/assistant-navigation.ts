import type {
  ConversationExecutorRef,
  WorkspaceModeSnapshot,
} from "@anypal/contracts";
import type { AssistantConversationIdentity } from "../shared/types";

export interface ConversationLocation {
  readonly projectId?: string | undefined;
  readonly sessionId?: string | undefined;
}

export const conversationLocationKey = (location: ConversationLocation) =>
  JSON.stringify([location.projectId, location.sessionId ?? ""]);

export interface AssistantConversationOwnership {
  readonly location: ConversationLocation;
  readonly identity: AssistantConversationIdentity | null;
}

interface NavigationAttempt {
  readonly origin: ConversationLocation;
  readonly contextKey?: string | undefined;
  target?: ConversationLocation | undefined;
}

/** An external conversation selection supersedes work still opening a contact. */
export class AssistantNavigation {
  private attempt?: NavigationAttempt | undefined;
  private revision = 0;
  private route?: WorkspaceModeSnapshot["navigation"];
  private ignoredRouteId: number | undefined;
  private arrived = false;
  constructor(private location: ConversationLocation) {}

  get version(): number {
    return this.revision;
  }
  get opening(): boolean {
    return !!this.attempt;
  }
  get pending(): boolean {
    return !!this.route && this.acceptsRoute(this.route.id) && !this.arrived;
  }
  acceptsRoute(id: number): boolean {
    return id !== this.ignoredRouteId;
  }

  observe(
    location: ConversationLocation &
      Partial<Pick<WorkspaceModeSnapshot, "context" | "navigation">>,
  ): "unchanged" | "internal" | "external" {
    const previous = this.location;
    this.location = location;
    if (location.navigation && location.navigation.id !== this.route?.id) {
      this.route = location.navigation;
      this.ignoredRouteId = undefined;
      this.arrived = false;
      if (this.attempt?.target?.sessionId === this.route.sessionId)
        return "internal";
      this.revision++;
      this.attempt = undefined;
      return "external";
    }
    if (location.navigation) this.route = location.navigation;
    if (this.route && !this.acceptsRoute(this.route.id)) return "internal";
    if (this.route && !this.arrived) {
      this.arrived = !assistantNavigationPending({
        ...location,
        navigation: this.route,
      });
      return "internal";
    }
    if (conversationLocationKey(location) === conversationLocationKey(previous))
      return "unchanged";
    if (
      this.attempt?.contextKey &&
      location.context?.key === this.attempt.contextKey
    )
      return "internal";
    if (
      this.attempt?.target &&
      conversationLocationKey(location) ===
        conversationLocationKey(this.attempt.target)
    )
      return "internal";
    this.revision++;
    this.attempt = undefined;
    return "external";
  }

  begin(target?: ConversationLocation, contextKey?: string): NavigationAttempt {
    this.revision++;
    this.ignoredRouteId = this.route?.id;
    const attempt = { origin: this.location, target, contextKey };
    this.attempt = attempt;
    return attempt;
  }

  setTarget(attempt: NavigationAttempt, target: ConversationLocation): boolean {
    if (!this.isCurrent(attempt)) return false;
    attempt.target = target;
    return true;
  }

  isCurrent(attempt: NavigationAttempt): boolean {
    if (this.attempt !== attempt) return false;
    if (attempt.contextKey) return true;
    const location = conversationLocationKey(this.location);
    return (
      location === conversationLocationKey(attempt.origin) ||
      (!!attempt.target && location === conversationLocationKey(attempt.target))
    );
  }

  finish(attempt: NavigationAttempt): boolean {
    if (!this.isCurrent(attempt)) return false;
    this.attempt = undefined;
    return true;
  }

  cancel(): void {
    this.revision++;
    this.attempt = undefined;
  }
}

export function assistantNavigationPending(
  snapshot: ConversationLocation &
    Partial<Pick<WorkspaceModeSnapshot, "context" | "navigation">>,
): boolean {
  const target = snapshot.navigation;
  return Boolean(
    target &&
      (!target.contextKey ||
        target.contextKey !== snapshot.context?.key ||
        conversationLocationKey(target) !== conversationLocationKey(snapshot)),
  );
}

export function assistantConversationReady(
  snapshot: Pick<
    WorkspaceModeSnapshot,
    "projectId" | "sessionId" | "context" | "navigation"
  >,
  ownership: AssistantConversationOwnership | undefined,
  executor: ConversationExecutorRef | undefined,
): boolean {
  return Boolean(
    snapshot.sessionId &&
      !assistantNavigationPending(snapshot) &&
      ownership &&
      executor &&
      ownership.identity &&
      ownership.identity.kind === "chat" &&
      conversationLocationKey(snapshot) ===
        conversationLocationKey(ownership.location) &&
      ownership.identity.id === executor.id &&
      snapshot.context?.key === executor.id &&
      snapshot.context?.executor?.source === executor.source &&
      snapshot.context?.executor?.id === executor.id,
  );
}
