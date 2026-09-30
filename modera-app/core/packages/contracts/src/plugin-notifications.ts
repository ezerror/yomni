/** Legacy plain-text publish shorthand. System policy chooses the delivery channel. */
export interface PluginNotification {
  readonly title: string;
  readonly body: string;
  readonly silent?: boolean;
}

/** Owner-bound host capability; providers never receive Electron objects. */
export interface PluginNotificationsApi {
  publish(notification: import("./notifications").NotificationInput, scope?: {
    readonly projectId?: string;
    readonly signal?: AbortSignal;
  }): Promise<import("./notifications").NotificationRecord>;
  update(id: string, patch: Partial<Pick<import("./notifications").NotificationInput, "title" | "body" | "pending">>, scope?: {
    readonly projectId?: string;
    readonly signal?: AbortSignal;
  }): Promise<void>;
  show(notification: PluginNotification, scope?: {
    readonly projectId?: string;
    readonly signal?: AbortSignal;
  }): Promise<{ supported: boolean }>;
}
