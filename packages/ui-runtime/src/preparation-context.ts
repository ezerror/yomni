import * as React from "react";
import type { PagePreparation } from "./page-preparation";

export const PreparationContext = React.createContext<PagePreparation | undefined>(
  undefined,
);

/** A child can commit in a portal or slot before its parent's layout effect.
 * Record that report immediately, but only register committed, live trees. */
export function usePreparationReport(identity: string, enabled = true, failure?: unknown) {
  const page = React.useContext(PreparationContext);
  const task = React.useMemo(() => {
    let pending = true;
    let error: unknown;
    let current: PagePreparation | undefined;
    const report = (next: boolean, cause?: unknown) => {
      if (pending === next && error === cause) return;
      pending = next;
      error = cause;
      current?.update(report, pending, error);
    };
    return {
      report,
      attach(target: PagePreparation) {
        current = target;
        target.update(report, pending, error);
        return () => {
          current = undefined;
          target.remove(report);
        };
      },
    };
  }, [identity]);
  React.useLayoutEffect(() => {
    if (!page) return;
    if (failure != null) {
      page.update(task, false, failure);
      return () => page.remove(task);
    }
    if (enabled) return task.attach(page);
  }, [page, task, enabled, failure]);
  return task.report;
}
