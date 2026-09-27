/** Plain-text system notification. OS delivery may be suppressed by system settings. */
export interface PluginNotification {
  readonly title: string;
  readonly body: string;
  readonly silent?: boolean;
}

/** Owner-bound host capability; providers never receive Electron objects. */
export interface PluginNotificationsApi {
  show(notification: PluginNotification, scope?: {
    readonly projectId?: string;
    readonly signal?: AbortSignal;
  }): Promise<{ supported: boolean }>;
}
