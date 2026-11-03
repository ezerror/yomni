import type { RunExecutionClient } from "@anypal/plugin-sdk/run-execution";
import { observeServiceEvents, applicationServices } from "@anypal/plugin-sdk/application-clients";

export const runApi = {
  interruptWithQueued: (
    ...args: Parameters<RunExecutionClient["interruptWithQueued"]>
  ) => applicationServices().runs.interruptWithQueued(...args),
  retryQueued: (...args: Parameters<RunExecutionClient["retryQueued"]>) =>
    applicationServices().runs.retryQueued(...args),
  steerQueued: (...args: Parameters<RunExecutionClient["steerQueued"]>) =>
    applicationServices().runs.steerQueued(...args),
  list: () => applicationServices().runs.list(),
  enqueue: (...args: Parameters<RunExecutionClient["enqueue"]>) =>
    applicationServices().runs.enqueue(...args),
  start: (
    input: Parameters<RunExecutionClient["start"]>[0],
    binding?: import("@anypal/contracts").NativeComposerDraftBinding,
  ) => {
    if (!binding) return applicationServices().runs.start(input);
    const { projectId, ...request } = input;
    return applicationServices()
      .composerDrafts.withScope({ ...(projectId ? { projectId } : {}) })
      .start({ binding, input: request });
  },
  cancel: (...args: Parameters<RunExecutionClient["cancel"]>) =>
    applicationServices().runs.cancel(...args),
  onEvent: (
    listener: (
      event: import("@anypal/contracts/run-execution").RunEvent,
    ) => void,
  ) =>
    observeServiceEvents(
      (signal) => applicationServices().runs.events({ signal }),
      listener,
    ),
};
