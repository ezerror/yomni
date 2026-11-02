import type { RunExecutionClient } from "@anypal/plugin-sdk/run-execution";
import { observeServiceEvents, workbenchServices } from "../services";

export const runApi = {
  interruptWithQueued: (
    ...args: Parameters<RunExecutionClient["interruptWithQueued"]>
  ) => workbenchServices().runs.interruptWithQueued(...args),
  retryQueued: (...args: Parameters<RunExecutionClient["retryQueued"]>) =>
    workbenchServices().runs.retryQueued(...args),
  steerQueued: (...args: Parameters<RunExecutionClient["steerQueued"]>) =>
    workbenchServices().runs.steerQueued(...args),
  list: () => workbenchServices().runs.list(),
  enqueue: (...args: Parameters<RunExecutionClient["enqueue"]>) =>
    workbenchServices().runs.enqueue(...args),
  start: (
    input: Parameters<RunExecutionClient["start"]>[0],
    binding?: import("@anypal/contracts").NativeComposerDraftBinding,
  ) => {
    if (!binding) return workbenchServices().runs.start(input);
    const { projectId, ...request } = input;
    return workbenchServices()
      .composerDrafts.withScope({ ...(projectId ? { projectId } : {}) })
      .start({ binding, input: request });
  },
  cancel: (...args: Parameters<RunExecutionClient["cancel"]>) =>
    workbenchServices().runs.cancel(...args),
  onEvent: (
    listener: (
      event: import("@anypal/contracts/run-execution").RunEvent,
    ) => void,
  ) =>
    observeServiceEvents(
      (signal) => workbenchServices().runs.events({ signal }),
      listener,
    ),
};
