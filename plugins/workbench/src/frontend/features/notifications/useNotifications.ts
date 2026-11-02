import { useEffect, useState } from "react";
import type { NotificationSnapshot } from "@anypal/contracts";
import { workbenchServices } from "../../services";
import { observeNotificationChanges } from "./notification-client";
import { useTranslation } from "react-i18next";
export function useNotifications() {
  const [snapshot, setSnapshot] = useState<NotificationSnapshot>();
  const [error, setError] = useState("");
  const { t } = useTranslation("core");
  useEffect(() => {
    let alive = true;
    const accept = (next: NotificationSnapshot) => {
      if (alive)
        setSnapshot((previous) =>
          !previous || next.revision >= previous.revision ? next : previous,
        );
    };
    const unsubscribe = observeNotificationChanges(accept);
    void workbenchServices()
      .notifications.snapshot()
      .then(accept)
      .catch(() => {
        if (alive) setError(t("notifications.unavailable"));
      });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [t]);
  return { snapshot, error };
}
