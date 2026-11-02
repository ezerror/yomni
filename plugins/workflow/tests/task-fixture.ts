import type { PluginTasksApi, PluginTaskStart } from "@anypal/contracts";

/** Local task protocol double; production uses the runtime's retained task handle. */
export function taskFixture(
  queue?: ((signal: AbortSignal) => Promise<void>)[],
): PluginTasksApi {
  return {
    start<T>(input: PluginTaskStart<T>) {
      const signal =
        input.signal ?? input.context?.signal ?? new AbortController().signal;
      const execute = (operationSignal: AbortSignal) =>
        input.run({
          signal: operationSignal,
          update() {},
          invocation: { ...input.context, signal: operationSignal } as never,
        });
      let result: Promise<T> | undefined;
      if (queue)
        queue.push(async (nextSignal) => {
          result = execute(nextSignal);
          await result;
        });
      else result = execute(signal);
      return {
        id: "test-task",
        result: () =>
          result ??
          Promise.reject(
            new Error("Run the queued task before reading its result"),
          ),
        snapshot: async () => {
          throw new Error("No task snapshot in this algorithm fixture");
        },
        subscribe: () => () => {},
        cancel: async () => {
          throw new Error("No task cancellation in this algorithm fixture");
        },
      };
    },
  };
}
