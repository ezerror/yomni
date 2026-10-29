import type {
  ConversationExecutorRef,
  ModelSelection,
} from "@anypal/contracts";

export const CHANNEL_KINDS = [
  "weixin",
  "qq",
  "wecom",
  "feishu",
  "yuanbao",
  "dingtalk",
  "telegram",
  "discord",
  "xiaoyi",
  "mqtt",
] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export type ConnectionState = "disabled" | "connecting" | "connected" | "error";

export interface ChannelAccount {
  id: string;
  kind: ChannelKind;
  name: string;
  enabled: boolean;
  projectId: string;
  selection: ModelSelection;
  executor?: ConversationExecutorRef;
  fields: Record<string, unknown>;
  responseMode: "stream" | "invoke";
  showThinking: boolean;
  showToolHints: boolean;
}

export interface ChannelAttachment {
  name: string;
  mimeType?: string;
  kind?: "image" | "audio" | "video" | "file";
  data?: Uint8Array;
  url?: string;
}

/** Platform reply tokens remain in this ephemeral envelope, never durable routes. */
export interface ChannelMessage {
  id: string;
  conversationId: string;
  threadId?: string;
  senderId: string;
  senderName?: string;
  text: string;
  group: boolean;
  mentioned: boolean;
  attachments?: ChannelAttachment[];
  metadata?: Record<string, unknown>;
}

export interface ChannelReply {
  text: string;
  final: boolean;
  /** Stable per-run key lets transports edit their own streaming reply. */
  key?: string;
  /** Discard provisional text preceding a native tool boundary. */
  reset?: boolean;
  attachments?: ChannelAttachment[];
}

export interface ChannelSetupRequest {
  action: "begin" | "poll" | "cancel";
  token?: string;
  fields?: Record<string, unknown>;
}

export interface ChannelSetupResult {
  status: "pending" | "scanned" | "success" | "expired" | "cancelled";
  token?: string;
  qrUrl?: string;
  verificationUrl?: string;
  userCode?: string;
  fields?: Record<string, unknown>;
}

export interface ChannelAdapterHost {
  signal: AbortSignal;
  receive(message: ChannelMessage): Promise<void>;
  control?(message: ChannelMessage, action: "reset" | "cancel"): Promise<void>;
  status(state: ConnectionState, reason?: string): void;
}

export interface ChannelAdapter {
  start(): Promise<void>;
  stop(): Promise<void>;
  probe(): Promise<void>;
  beginReply?(message: ChannelMessage, signal?: AbortSignal): Promise<void>;
  typing?(message: ChannelMessage): Promise<void>;
  send(message: ChannelMessage, reply: ChannelReply): Promise<void>;
  setup?(request: ChannelSetupRequest): Promise<ChannelSetupResult>;
}

export type ChannelAdapterFactory = (
  account: ChannelAccount,
  host: ChannelAdapterHost,
) => ChannelAdapter;
