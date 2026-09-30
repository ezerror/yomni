import { useEffect, useState } from "react";
import type { NotificationSnapshot } from "@modera/contracts";
export function useNotifications() {
  const [snapshot, setSnapshot] = useState<NotificationSnapshot>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    const accept = (next: NotificationSnapshot) => {
      if (alive)
        setSnapshot((previous) =>
          !previous || next.revision >= previous.revision ? next : previous,
        );
    };
    const unsubscribe = window.modera.notifications.onChanged(accept);
    void window.modera.notifications
      .snapshot()
      .then(accept)
      .catch((error) => {
        if (alive) setError(String(error));
      });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  return { snapshot, error };
}
