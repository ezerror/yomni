import type { PluginWorkspaceModeProps } from "@yomni/contracts";
import type {
  AssistantUiOperationReceipt,
  AssistantUiOperationResult,
} from "../shared/ui-operations";

type OperationApi = Pick<PluginWorkspaceModeProps["api"], "signal" | "command">;

function receipt(value: unknown): value is AssistantUiOperationReceipt {
  return (
    !!value &&
    typeof value === "object" &&
    "kind" in value &&
    value.kind === "operation" &&
    "id" in value &&
    typeof value.id === "string"
  );
}

function pause(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(finish, 200);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** Each request stays short; the plugin's existing managed task owns the work. */
export async function executeAssistantOperation<T>(
  api: OperationApi,
  operation: string,
  input?: unknown,
): Promise<T> {
  const invoke = <TResult>(name: string, value?: unknown) => {
    api.signal.throwIfAborted();
    return api.command.execute<TResult>("yomni.app-assistants.ui", {
      operation: name,
      ...(value === undefined ? {} : { input: value }),
    });
  };
  const result = await invoke<unknown>(operation, input);
  if (!receipt(result)) return result as T;
  for (;;) {
    await pause(api.signal);
    const state = await invoke<AssistantUiOperationResult<T>>(
      "operationResult",
      { id: result.id },
    );
    if (state.status === "succeeded") return state.value as T;
    if (state.status === "pending") continue;
    const cancelled = state.status === "cancelled";
    throw Object.assign(
      new Error(
        cancelled
          ? "The memory operation was cancelled. You can try again."
          : "The memory operation could not finish. Refresh and try again.",
      ),
      { code: cancelled ? "OPERATION_CANCELLED" : state.code },
    );
  }
}
