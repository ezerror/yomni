import {
  useApplicationServices,
  observeServiceEvents,
} from "@anypal/plugin-sdk/application-clients";
import { useEffect, useState } from "react";
import type { TaskSnapshot } from "@anypal/contracts";
/** Each mounted task entry owns its public subscription and current contributor authority. */
export function usePublicTasks() {
  const { presentation } = useApplicationServices();
  const [tasks, setTasks] = useState<readonly TaskSnapshot[]>([]);
  useEffect(() => {
    let active = true,
      revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const refresh = async () => {
      timer = undefined;
      const version = ++revision;
      try {
        const snapshot = await presentation
          .withScope({ signal: controller.signal })
          .tasks();
        if (active && version === revision) setTasks(snapshot);
      } catch {
        if (active && version === revision) setTasks([]);
      }
    };
    const stop = observeServiceEvents(
      (signal) => presentation.withScope({ signal }).taskChanges(),
      () => {
        timer ??= setTimeout(() => void refresh(), 100);
      },
    );
    void refresh();
    return () => {
      active = false;
      ++revision;
      controller.abort();
      stop();
      clearTimeout(timer);
    };
  }, [presentation]);
  return tasks;
}
