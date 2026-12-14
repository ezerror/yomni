export type NotificationTarget =
  | { type: "conversation"; sessionId: string }
  | { type: "file"; path: string; sessionId: string }
  | {
      type: "panel";
      id: string;
      resource?: string | undefined;
      sessionId: string;
    }
  | { type: "settings"; section: "general" | "notifications" | "plugins" };

/** Serializable content; callbacks and executable HTML never enter persisted messages. */
export interface NotificationInteraction {
  options?: { id: string; label: string }[] | undefined;
  multiple?: boolean | undefined;
  input?:
    | {
        label: string;
        placeholder?: string | undefined;
        maxLength?: number | undefined;
      }
    | undefined;
  actions: {
    id: string;
    label: string;
    variant?: "primary" | "secondary" | "danger" | undefined;
  }[];
}
export interface NotificationActionValues {
  selected: string[];
  text: string;
}
export interface NotificationInput {
  title: string;
  body: string;
  key?: string | undefined;
  level?: "info" | "success" | "warning" | "error" | undefined;
  pending?: boolean | undefined;
  target?: NotificationTarget | undefined;
  interaction?: NotificationInteraction | undefined;
  kind?: "question" | "approval" | "result" | "message" | undefined;
  /** A live request remains owned and validated by its source plugin. */
  request?: NotificationRequestBinding | undefined;
}
export interface NotificationRequestBinding {
  id: string;
  runId: string;
  questions?:
    | readonly import("./plugin-conversation-runs").ConversationRunQuestion[]
    | undefined;
  detail?: string | undefined;
}
export interface NotificationRequestItem {
  projectId?: string | undefined;
  sessionId: string;
  input: NotificationInput & {
    key: string;
    request: NotificationRequestBinding;
  };
}
export interface NotificationRequestResponse {
  id: string;
  runId: string;
  value: boolean | string | null;
}
export interface NotificationRecord extends NotificationInput {
  id: string;
  source: string;
  sourceLabel: string;
  projectId?: string | undefined;
  projectLabel?: string | undefined;
  createdAt: string;
  read: boolean;
  resolvedAt?: string | undefined;
  /** The Inbox hides this item from attention until this ISO timestamp. */
  snoozedUntil?: string | undefined;
  resolution?: "resolved" | "expired" | undefined;
  version?: number | undefined;
  /** Pending records are checked against the source after activation. */
  checking?: boolean | undefined;
  pending: boolean;
  level: "info" | "success" | "warning" | "error";
}
export interface NotificationPreferences {
  desktop: boolean;
  sound: boolean;
  doNotDisturb: boolean;
  /** Optional absolute end, in milliseconds since epoch. Omit for manual resume. */
  quietUntil?: number | undefined;
  mutedKinds?: NonNullable<NotificationInput["kind"]>[] | undefined;
  mutedSources: string[];
}
export interface NotificationSnapshot {
  revision: number;
  items: NotificationRecord[];
  preferences: NotificationPreferences;
}
export interface NotificationsDesktopApi {
  action(
    id: string,
    actionId: string,
    values: NotificationActionValues,
  ): Promise<void>;
  snapshot(): Promise<NotificationSnapshot>;
  change(id: string, operation: "read" | "remove" | "open"): Promise<void>;
  readAll(): Promise<void>;
  clearRead(): Promise<void>;
  preferences(value: NotificationPreferences): Promise<void>;
  context(value: { projectId?: string; sessionId?: string }): Promise<void>;
  center(
    open: boolean,
    anchor?: { x: number; y: number; width: number; height: number },
  ): Promise<void>;
  preview(
    open: boolean,
    anchor?: { x: number; y: number; width: number; height: number },
  ): Promise<void>;
  settings(): Promise<void>;
  fitBanner(height: number): Promise<void>;
  dismiss(id?: string): Promise<void>;
  overlay(): Promise<{
    mode: "center" | "preview" | "banner";
    item?: NotificationRecord;
    banners: NotificationRecord[];
    queued: number;
    snapshot: NotificationSnapshot;
  }>;
  onChanged(listener: (snapshot: NotificationSnapshot) => void): () => void;
  onOverlay(listener: () => void): () => void;
  onNavigate(
    listener: (value: {
      projectId?: string;
      target: NotificationTarget;
    }) => void,
  ): () => void;
}
