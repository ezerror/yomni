import {
  unwrapHostResult,
  type DesktopApi,
  type HostResult,
} from "@modera/contracts";

type Runs = DesktopApi["runs"];

const unwrap = async <T>(promise: Promise<HostResult<T>>): Promise<T> =>
  unwrapHostResult(await promise);

/** Restore Promise rejection in the page, after the result crosses contextBridge as data. */
export const runApi = {
  interruptWithQueued: (...args: Parameters<Runs["interruptWithQueued"]>) =>
    unwrap(window.modera.runs.interruptWithQueued(...args)),
  retryQueued: (...args: Parameters<Runs["retryQueued"]>) =>
    unwrap(window.modera.runs.retryQueued(...args)),
  steerQueued: (...args: Parameters<Runs["steerQueued"]>) =>
    unwrap(window.modera.runs.steerQueued(...args)),
  list: () => unwrap(window.modera.runs.list()),
  enqueue: (...args: Parameters<Runs["enqueue"]>) =>
    unwrap(window.modera.runs.enqueue(...args)),
  start: (...args: Parameters<Runs["start"]>) =>
    unwrap(window.modera.runs.start(...args)),
  cancel: (...args: Parameters<Runs["cancel"]>) =>
    unwrap(window.modera.runs.cancel(...args)),
  onEvent: (...args: Parameters<Runs["onEvent"]>) =>
    window.modera.runs.onEvent(...args),
};
