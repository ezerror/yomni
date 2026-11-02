export type {
  NotificationInput,
  NotificationRecord,
  NotificationTarget,
  NotificationInteraction,
  NotificationActionValues,
  NotificationPreferences,
  NotificationSnapshot,
} from "./notifications";

export const NOTIFICATIONS_OWNER = "pal.notifications";
export const NOTIFICATIONS_QUERY = {
  contract: "pal.notifications.query",
  apiVersion: 1,
} as const;
export const NOTIFICATIONS_MANAGEMENT = {
  contract: "pal.notifications.management",
  apiVersion: 1,
} as const;
export const NOTIFICATIONS_PUBLISHER = {
  contract: "pal.notifications.publisher",
  apiVersion: 1,
} as const;
/** A caller-owned pending notice releases when its activity settles or is cancelled. */
export const NOTIFICATIONS_PENDING = {
  contract: "pal.notifications.pending",
  apiVersion: 1,
  transport: "reference",
} as const;
export const NOTIFICATION_ACTIONS = {
  contract: "pal.notifications.actions",
  apiVersion: 1,
} as const;
export const NATIVE_NOTIFICATIONS = {
  contract: "pal.platform.native-notifications",
  apiVersion: 1,
} as const;

export interface NotificationViewContext {
  readonly clientId: string;
  readonly focused: boolean;
  readonly visible: boolean;
  readonly projectId?: string;
  readonly sessionId?: string;
}
export interface NotificationAnchor {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface NotificationPresentation {
  readonly clientId: string;
  readonly mode: "center" | "preview" | "banner";
  readonly visible: boolean;
  readonly anchor?: NotificationAnchor;
  readonly item?: import("./notifications").NotificationRecord;
  readonly banners: readonly import("./notifications").NotificationRecord[];
  readonly queued: number;
  readonly height?: number;
}
export interface NotificationNavigation {
  readonly clientId?: string;
  readonly projectId?: string;
  readonly target: import("./notifications").NotificationTarget;
}
export interface NotificationChanged {
  readonly snapshot: import("./notifications").NotificationSnapshot;
  readonly notice?: import("./notifications").NotificationRecord;
}
export type NativeNotificationEvent = {
  readonly id: string;
  readonly type: "click" | "closed" | "failed";
};
export interface NotificationActionInvocation {
  readonly id: string;
  readonly notificationId: string;
  readonly values: import("./notifications").NotificationActionValues;
}
export const NOTIFICATION_QUERY_METHODS = ["snapshot", "overlay"] as const;
export const NOTIFICATION_MANAGEMENT_METHODS = [
  "action",
  "change",
  "readAll",
  "clearRead",
  "preferences",
  "context",
  "center",
  "preview",
  "dismiss",
  "fitBanner",
  "settings",
  "releaseContext",
] as const;
