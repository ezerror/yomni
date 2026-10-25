import {
  unwrapHostResult,
  type DesktopApi,
  type HostResult,
} from "@anypal/contracts";

type Runs = DesktopApi["runs"];

const unwrap = async <T>(promise: Promise<HostResult<T>>): Promise<T> =>
  unwrapHostResult(await promise);

/** Restore Promise rejection in the page, after the result crosses contextBridge as data. */
export const runApi = {
  interruptWithQueued: (...args: Parameters<Runs["interruptWithQueued"]>) =>
    unwrap(window.pal.runs.interruptWithQueued(...args)),
  retryQueued: (...args: Parameters<Runs["retryQueued"]>) =>
    unwrap(window.pal.runs.retryQueued(...args)),
  steerQueued: (...args: Parameters<Runs["steerQueued"]>) =>
    unwrap(window.pal.runs.steerQueued(...args)),
  list: () => unwrap(window.pal.runs.list()),
  enqueue: (...args: Parameters<Runs["enqueue"]>) =>
    unwrap(window.pal.runs.enqueue(...args)),
  start: (...args: Parameters<Runs["start"]>) =>
    unwrap(window.pal.runs.start(...args)),
  cancel: (...args: Parameters<Runs["cancel"]>) =>
    unwrap(window.pal.runs.cancel(...args)),
  onEvent: (...args: Parameters<Runs["onEvent"]>) =>
    window.pal.runs.onEvent(...args),
};
