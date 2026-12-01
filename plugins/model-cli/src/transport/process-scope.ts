import { AsyncLocalStorage } from "node:async_hooks";
import type { ChildProcess } from "node:child_process";
import { isRemoteProcess } from "@yomni/plugin-sdk/workspace-process";
import { terminateTree } from "./terminate-tree";

const current = new AsyncLocalStorage<CliProcessScope>();
export const currentCliProcessScope = () => current.getStore();
/** Private owner scope: no process or activation is borrowed from the application host. */
export class CliProcessScope {
  private readonly children = new Map<ChildProcess, Promise<void>>();
  private readonly closed = new AbortController();
  readonly signal: AbortSignal;
  constructor(parent: AbortSignal) {
    this.signal = AbortSignal.any([parent, this.closed.signal]);
  }
  run<T>(operation: () => T): T {
    this.signal.throwIfAborted();
    return current.run(this, operation);
  }
  track(child: ChildProcess): void {
    const abort = () => terminateTree(child);
    const stopped = new Promise<void>((resolve) => {
      const finish = () => {
        this.signal.removeEventListener("abort", abort);
        this.children.delete(child);
        resolve();
      };
      child.once("close", finish);
      this.signal.addEventListener("abort", abort, { once: true });
      if (this.signal.aborted) abort();
    });
    this.children.set(child, stopped);
  }
  idle(): Promise<unknown> {
    return Promise.all(this.children.values());
  }
  localPids(): readonly number[] {
    if (this.signal.aborted) return [];
    return [...this.children.keys()].flatMap((child) =>
      child.pid && !isRemoteProcess(child) && child.exitCode === null &&
      child.signalCode === null ? [child.pid] : [],
    );
  }
  async close(): Promise<void> {
    this.closed.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(this.children.values()),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error("CLI subprocesses did not exit after cancellation"),
              ),
            5000,
          );
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
