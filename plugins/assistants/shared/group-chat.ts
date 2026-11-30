import type { ModelSelection } from "@yomni/contracts";
import type { ConversationRunInteraction } from "@yomni/contracts/plugin-conversation-runs";

export const GROUP_MIN_MEMBERS = 2;
export const GROUP_MAX_MEMBERS = 6;

export interface GroupMember {
  readonly id: string;
  readonly name: string;
  readonly avatar?: string;
}

export interface GroupSummary {
  readonly id: string;
  readonly name: string;
  readonly members: readonly GroupMember[];
  readonly updatedAt: string;
}

export interface GroupMessage {
  readonly id: string;
  readonly member?: GroupMember;
  readonly content: string;
  readonly createdAt: string;
  readonly status?: "failed" | "interrupted" | "cancelled";
  readonly handoffFrom?: GroupMember;
  readonly retryable?: boolean;
}

export interface GroupWork {
  readonly member: GroupMember;
  readonly content: string;
  readonly interactions: readonly GroupInteraction[];
  readonly pending: readonly GroupMember[];
  readonly unavailable?: boolean;
  readonly handoffFrom?: GroupMember;
  readonly retrying?: boolean;
}

export interface GroupInteraction extends ConversationRunInteraction {
  readonly requestDetails?: {
    readonly toolName: string;
    readonly titles?: { readonly en: string; readonly zh: string };
    readonly input?: unknown;
  };
}

export interface GroupChat extends GroupSummary {
  readonly messages: readonly GroupMessage[];
  readonly active?: GroupWork;
}

export interface GroupConfigure {
  readonly name: string;
  readonly memberIds: readonly string[];
}

export interface GroupSend {
  readonly id: string;
  readonly content: string;
  readonly memberIds?: readonly string[];
  readonly selection: ModelSelection;
}

export interface GroupInteractionInput {
  readonly id: string;
  readonly interactionId: string;
  readonly value: boolean | string | null;
}
