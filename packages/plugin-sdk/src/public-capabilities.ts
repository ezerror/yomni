import type {
  PublicCapabilitiesApi,
  TaskHandle,
  TaskSnapshot,
} from "@anypal/contracts/plugin";
/** Transport contains JSON only. Handles and listeners remain in the calling environment. */
export function createPublicCapabilities(
  invoke: (operation: string, input: unknown) => Promise<unknown>,
  changed: (listener: () => void) => () => void,
): PublicCapabilitiesApi {
  const call = async <T>(op: string, input: unknown): Promise<T> => {
    try {
      return (await invoke(op, input)) as T;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      const code = message.match(
        /TASK_CANCELLED|TASK_FAILED|RESULT_EXPIRED/,
      )?.[0];
      if (code)
        throw Object.assign(new Error(code), {
          code,
          name:
            code === "TASK_CANCELLED"
              ? "TaskCancelledError"
              : code === "TASK_FAILED"
                ? "TaskFailedError"
                : "ResultExpiredError",
        });
      throw cause;
    }
  };
  const handle = <T>(id: string): TaskHandle<T> => ({
    id,
    snapshot: () => call("tasks.snapshot", { id }),
    cancel: () => call("tasks.cancel", { id }),
    result: () => call("tasks.result", { id }),
    subscribe(listener, onError) {
      let alive = true,
        revision = -1,
        pending = false,
        dirty = false;
      const refresh = async () => {
        if (pending) {
          dirty = true;
          return;
        }
        pending = true;
        try {
          const snapshot = await call<TaskSnapshot>("tasks.snapshot", { id });
          if (alive && snapshot.revision > revision) {
            revision = snapshot.revision;
            listener(snapshot);
          }
        } catch (error) {
          if (alive) onError?.(error);
        } finally {
          pending = false;
          if (alive && dirty) {
            dirty = false;
            void refresh();
          }
        }
      };
      const off = changed(() => void refresh());
      void refresh();
      return () => {
        alive = false;
        off();
      };
    },
  });
  return {
    notification: {
      publish: (input) => call("notification.publish", input),
      update: (id, patch) => call("notification.update", { id, patch }),
    },
    toast: {
      async show(input) {
        const id = await call<string>("toast.show", input);
        return { id, close: () => call("interaction.close", { id }) };
      },
    },
    message: {
      async show(input) {
        const id = await call<string>("message.show", input);
        return {
          id,
          close: () => call("interaction.close", { id }),
          update: (patch) => call("message.update", { id, patch }),
        };
      },
    },
    dialog: {
      confirm: (input) => call("dialog.confirm", input),
      prompt: (input) => call("dialog.prompt", input),
      alert: (input) => call("dialog.alert", input),
    },
    picker: {
      directory: (input) => call("picker.directory", input ?? {}),
      files: (input) => call("picker.files", input ?? {}),
    },
    tasks: {
      async submit<T>(input: import("@anypal/contracts/plugin").TaskSubmit) {
        return handle<T>(await call<string>("tasks.submit", input));
      },
      list: (filter) => call("tasks.list", filter ?? {}),
      async get<T>(id: string) {
        await call("tasks.snapshot", { id });
        return handle<T>(id);
      },
    },
  };
}
