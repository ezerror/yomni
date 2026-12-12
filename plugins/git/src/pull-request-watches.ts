import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { NotificationInput } from "@yomni/plugin-sdk/notifications";
import {
  githubRepository,
  GitHubReadError,
  pullRequestChanges,
  type PullRequestState,
} from "./github-pull-request";

interface Watch {
  sessionId: string;
  projectId?: string;
  repository: string;
  number: number;
  locale: string;
  state: PullRequestState;
}
type Read = (
  watch: Pick<Watch, "repository" | "number" | "sessionId" | "projectId">,
  signal: AbortSignal,
) => Promise<PullRequestState>;
type Publish = (watch: Watch, input: NotificationInput) => Promise<void>;
const interval = 10 * 60_000;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

export class PullRequestWatches {
  private readonly watches = new Map<string, Watch>();
  private readonly next = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();
  private ticking?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private readonly ready: Promise<void>;

  constructor(
    private readonly directory: string,
    private readonly read: Read,
    private readonly publish: Publish,
    private readonly signal: AbortSignal,
  ) {
    this.ready = this.restore();
    // Report storage errors to the requesting operation without breaking ordinary change review.
    void this.ready.catch(() => {});
  }
  start() {
    this.timer = setInterval(() => void this.poll().catch(() => {}), 60_000);
    this.timer.unref?.();
    void this.poll().catch(() => {});
  }
  async close() {
    clearInterval(this.timer);
    await this.ticking?.catch(() => {});
    await this.queue;
  }
  private path(sessionId: string) {
    return join(this.directory, hash(sessionId) + ".json");
  }
  private async restore() {
    await mkdir(this.directory, { recursive: true });
    for (const file of await readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const value: Watch = JSON.parse(
        await readFile(join(this.directory, file), "utf8"),
      );
      if (
        this.path(value.sessionId) === join(this.directory, file) &&
        githubRepository("https://github.com/" + value.repository) ===
          value.repository &&
        Number.isSafeInteger(value.number) &&
        value.number > 0 &&
        Array.isArray(value.state?.failed)
      )
        this.watches.set(value.sessionId, value);
    }
  }
  private serial<T>(operation: () => Promise<T>) {
    const job = this.queue.then(operation);
    this.queue = job.catch(() => {});
    return job;
  }
  private async save(watch: Watch) {
    const file = this.path(watch.sessionId);
    const temp = file + "." + randomUUID();
    try {
      await writeFile(temp, JSON.stringify(watch));
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
    this.watches.set(watch.sessionId, watch);
  }
  async get(sessionId: string) {
    await this.ready;
    const watch = this.watches.get(sessionId);
    return watch
      ? {
          repository: watch.repository,
          number: watch.number,
          state: watch.state.state,
        }
      : null;
  }
  async follow(input: Omit<Watch, "state">, signal: AbortSignal) {
    await this.ready;
    const state = await this.read(input, signal);
    signal.throwIfAborted();
    await this.serial(async () => {
      await this.save({ ...input, state });
      this.next.set(input.sessionId, Date.now() + interval);
    });
    return this.get(input.sessionId);
  }
  async remove(sessionId: string) {
    await this.ready;
    await this.serial(async () => {
      await rm(this.path(sessionId), { force: true });
      this.watches.delete(sessionId);
      this.next.delete(sessionId);
    });
  }
  poll(now = Date.now()) {
    return (this.ticking ??= this.refresh(now).finally(() => {
      this.ticking = undefined;
    }));
  }
  private async refresh(now: number) {
    await this.ready;
    for (const watch of [...this.watches.values()]) {
      if (this.signal.aborted) return;
      if (
        watch.state.state !== "open" ||
        now < (this.next.get(watch.sessionId) ?? 0)
      )
        continue;
      let retryAt = now + interval;
      try {
        const state = await this.read(watch, this.signal);
        await this.serial(async () => {
          if (
            this.signal.aborted ||
            this.watches.get(watch.sessionId) !== watch
          )
            return;
          const zh = watch.locale.startsWith("zh");
          const changes = pullRequestChanges(watch.state, state, zh);
          if (changes.length)
            await this.publish(watch, {
              title: `${watch.repository} #${watch.number}`,
              body: changes.join(zh ? "、" : " · "),
              key:
                "pull-request-" +
                hash(
                  JSON.stringify([
                    watch.sessionId,
                    watch.repository,
                    watch.number,
                    watch.state,
                    state,
                  ]),
                ),
              level:
                state.failed.length || state.conflicts ? "warning" : "info",
              target: { type: "conversation", sessionId: watch.sessionId },
            });
          if (state.conflicts === null) state.conflicts = watch.state.conflicts;
          if (JSON.stringify(state) !== JSON.stringify(watch.state))
            await this.save({ ...watch, state });
        });
      } catch (error) {
        if (error instanceof GitHubReadError)
          retryAt = Math.max(retryAt, error.retryAt);
      } finally {
        if (this.watches.has(watch.sessionId))
          this.next.set(watch.sessionId, retryAt);
      }
    }
  }
}
