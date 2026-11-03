import { useEffect, useState } from "react";
import type { NotificationSnapshot } from "@anypal/contracts";
import {
  useApplicationServices,
  observeServiceEvents,
} from "@anypal/plugin-sdk/application-clients";
export function useNotifications() {
  const services = useApplicationServices();
  const [snapshot, setSnapshot] = useState<NotificationSnapshot>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const accept = (next: NotificationSnapshot) => {
      if (active)
        setSnapshot((previous) =>
          !previous || next.revision >= previous.revision ? next : previous,
        );
    };
    const stop = observeServiceEvents(
      (signal) => services.notifications.withScope({ signal }).changes(),
      (event) => accept(event.snapshot),
    );
    void services.notifications
      .snapshot()
      .then(accept)
      .catch(() => {
        if (active)
          setError(
            "Could not read notification settings. Reopen settings to try again.",
          );
      });
    return () => {
      active = false;
      stop();
    };
  }, []);
  return { snapshot, error };
}
