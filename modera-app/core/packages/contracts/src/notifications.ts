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

export interface NotificationInput {
  title: string;
  body: string;
  key?: string | undefined;
  level?: "info" | "success" | "warning" | "error" | undefined;
  pending?: boolean | undefined;
  target?: NotificationTarget | undefined;
}
export interface NotificationRecord extends NotificationInput {
  id: string;
  source: string;
  sourceLabel: string;
  projectId?: string | undefined;
  projectLabel?: string | undefined;
  createdAt: string;
  read: boolean;
  pending: boolean;
  level: "info" | "success" | "warning" | "error";
}
export interface NotificationPreferences {
  desktop: boolean;
  sound: boolean;
  doNotDisturb: boolean;
  mutedSources: string[];
}
export interface NotificationSnapshot {
  revision: number;
  items: NotificationRecord[];
  preferences: NotificationPreferences;
}
export interface NotificationsDesktopApi {
  snapshot(): Promise<NotificationSnapshot>;
  change(id: string, operation: "read" | "remove" | "open"): Promise<void>;
  readAll(): Promise<void>;
  clearRead(): Promise<void>;
  preferences(value: NotificationPreferences): Promise<void>;
  context(value: { projectId?: string; sessionId?: string }): Promise<void>;
  center(open: boolean): Promise<void>;
  settings(): Promise<void>;
  fitBanner(height: number): Promise<void>;
  dismiss(): Promise<void>;
  overlay(): Promise<{
    mode: "center" | "banner";
    item?: NotificationRecord;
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
