import type { PluginSlotItem, PluginSlotMount } from "./plugin-slots";

/** Local navigation target. Links carry identifiers, never an action or a path. */
export interface ConversationLinkTarget {
  readonly sessionId: string;
  readonly messageId?: string;
}

const sessionFormat = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const conversationLinkPattern = new RegExp(
  `^yomni://conversations/(${sessionFormat})(?:\\?message=([^&?#]+))?$`,
  "i",
);
const messageIdentifier = /^[a-z0-9][a-z0-9._:-]{0,199}$/i;

export function parseConversationLink(value: unknown): ConversationLinkTarget | undefined {
  if (typeof value !== "string" || value.length > 700 || value.trim() !== value)
    return undefined;
  const match = conversationLinkPattern.exec(value);
  if (!match) return undefined;
  const sessionId = match[1]!.toLowerCase();
  if (match[2] === undefined) return { sessionId };
  try {
    const messageId = decodeURIComponent(match[2]);
    if (messageIdentifier.test(messageId)) return { sessionId, messageId };
  } catch {
    // Invalid escapes are not a supported target.
  }
  return undefined;
}

export function conversationLink(target: ConversationLinkTarget): string | undefined {
  if (target.messageId !== undefined && !messageIdentifier.test(target.messageId))
    return undefined;
  const value = `yomni://conversations/${target.sessionId}${
    target.messageId === undefined ? "" : "?message=" + encodeURIComponent(target.messageId)
  }`;
  return parseConversationLink(value) ? value : undefined;
}

export interface ApplicationLaunchInput {
  readonly arguments: readonly string[];
  readonly cwd: string;
  readonly conversationLink?: {
    readonly url: string;
    readonly sequence: number;
  };
}

export interface WorkspaceModeEntry {
  readonly item: PluginSlotItem;
  readonly mount: PluginSlotMount;
  readonly title: string;
  readonly description?: string;
  readonly order: number;
  readonly isDefault: boolean;
}

/** A layout-owned view capability; it carries no domain service clients. */
export interface WorkspaceModes {
  readonly entries: readonly WorkspaceModeEntry[];
  readonly active?: WorkspaceModeEntry | undefined;
  select(id: string): void;
}

export interface StatusBarConversationScope {
  readonly sessionId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly remoteWorkspace?: boolean | undefined;
}

export interface ApplicationLayoutRegions<Node = unknown> {
  readonly sidebar: Node;
  readonly main: Node;
  readonly navigation?: Node;
  readonly header?: Node;
  readonly right?: Node;
  readonly bottom?: Node;
  readonly overlay?: Node;
  readonly statusBar?: StatusBarConversationScope & {
    readonly projectId?: string | undefined;
    readonly conversationScope?: {
      readonly subscribe: (listener: () => void) => () => void;
      readonly getSnapshot: () => StatusBarConversationScope;
      readonly preparation?: {
        readonly subscribe: (listener: () => void) => () => void;
        readonly getSnapshot: () => StatusBarConversationScope | undefined;
        readonly settle: (sessionId: string, error?: unknown) => void;
        readonly release: (sessionId: string) => void;
      } | undefined;
    } | undefined;
    readonly onOpenSettings: (section: string) => void;
    readonly onOpenConversation?: (
      sessionId: string,
      projectId?: string,
    ) => Promise<boolean>;
  };
  readonly sidebarWidth?: number;
  readonly className?: string;
  readonly navigationMerged?: boolean;
  readonly navigationDocked?: boolean;
}
