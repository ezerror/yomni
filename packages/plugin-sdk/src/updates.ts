import type { ServiceHandle } from "@anypal/contracts/plugin";
import type { AppUpdateApi, AppUpdateState } from "@anypal/contracts/updates";
export * from "@anypal/contracts/updates";

export function applicationUpdatesClient(handles: {
  query: ServiceHandle;
  operations: ServiceHandle;
}): AppUpdateApi {
  return {
    snapshot: () =>
      handles.query.call("snapshot", {}) as Promise<AppUpdateState>,
    check: () =>
      handles.operations.call("check", {}) as Promise<AppUpdateState>,
    download: async () => {
      await handles.operations.call("download", {});
    },
    cancel: async () => {
      await handles.operations.call("cancel", {});
    },
    install: async () => {
      await handles.operations.call("install", {});
    },
    onChanged(listener) {
      const events = handles.query.subscribe("changed");
      let active = true;
      void (async () => {
        try {
          for await (const event of events) {
            if (active) listener(event as AppUpdateState);
          }
        } catch (error) {
          if (active) console.warn("Update subscription ended", error);
        }
      })();
      return () => {
        active = false;
        void events.return?.();
      };
    },
  };
}
