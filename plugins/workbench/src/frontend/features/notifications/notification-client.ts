import type {
  NotificationNavigation,
  NotificationSnapshot,
} from "@anypal/contracts/notifications-entry";
import { observeServiceEvents, workbenchServices } from "../../services";

/** Presentation context belongs to this page rather than to a global desktop API. */
export const notificationClientId = crypto.randomUUID();

export function observeNotificationChanges(
  listener: (snapshot: NotificationSnapshot) => void,
): () => void {
  return observeServiceEvents(
    (signal) => workbenchServices().notifications.changes({ signal }),
    (change) => listener(change.snapshot),
  );
}

export function observeNotificationNavigation(
  listener: (value: NotificationNavigation) => void,
): () => void {
  return observeServiceEvents(
    (signal) => workbenchServices().notifications.navigations({ signal }),
    (value) => {
      if (!value.clientId || value.clientId === notificationClientId)
        listener(value);
    },
  );
}
