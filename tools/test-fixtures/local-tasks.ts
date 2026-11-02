import { randomUUID } from "node:crypto";
import type {
  PluginTasksApi,
  PluginTaskStart,
  TaskHandle,
  TaskSnapshot,
} from "@anypal/contracts/public-tasks";

/** Local task API double for source-function tests; no host-integration claims. */
export function localTasks(
  owner: AbortSignal,
  retain: (promise: Promise<unknown>) => void = () => {},
): PluginTasksApi {
  return {
    start<T>(input: PluginTaskStart<T>): TaskHandle<T> {
      const controller = new AbortController();
      const signal = AbortSignal.any([
        owner,
        controller.signal,
        ...(input.signal ? [input.signal] : []),
      ]);
      let state: TaskSnapshot = {
        id: randomUUID(),
        owner: "fixture.local-tasks",
        title: input.title,
        revision: 0,
        binding: {
          ...(input.context?.projectId
            ? { projectId: input.context.projectId }
            : {}),
          ...(input.context?.sessionId
            ? { sessionId: input.context.sessionId }
            : {}),
          ...(input.context?.workspacePath
            ? { workspacePath: input.context.workspacePath }
            : {}),
        },
        scope: input.scope ?? "plugin",
        status: "queued",
        resultAvailable: false,
      };
      const listeners = new Set<(snapshot: TaskSnapshot) => void>();
      const publish = (changes: Partial<TaskSnapshot>) => {
        state = { ...state, ...changes, revision: state.revision + 1 };
        for (const listener of listeners) listener(structuredClone(state));
      };
      const result = Promise.resolve().then(async () => {
        publish({ status: "running", startedAt: Date.now() });
        try {
          const value = await input.run({
            signal,
            invocation: input.context!,
            update: (progress) => publish({ progress }),
          });
          publish({
            status: signal.aborted ? "cancelled" : "succeeded",
            endedAt: Date.now(),
            resultAvailable: !signal.aborted,
          });
          return value;
        } catch (error) {
          publish({
            status: signal.aborted ? "cancelled" : "failed",
            endedAt: Date.now(),
            error: {
              code: "TASK_FAILED",
              message: error instanceof Error ? error.message : String(error),
            },
          });
          throw error;
        }
      });
      retain(result);
      void result.catch(() => {});
      return {
        id: state.id,
        snapshot: async () => structuredClone(state),
        subscribe: (listener) => {
          listeners.add(listener);
          listener(structuredClone(state));
          return () => {
            listeners.delete(listener);
          };
        },
        result: () => result,
        cancel: async () => {
          controller.abort();
          await result.catch(() => {});
          return structuredClone(state);
        },
      };
    },
  };
}
