import { AsyncResource } from "node:async_hooks";
import type { PluginContext, ServiceHandle } from "@yomni/contracts/plugin";
import {
  NOTIFICATION_REQUESTS,
  type NotificationRequestItem,
} from "@yomni/contracts/notifications-entry";
import type { NotificationService } from "./notification-service";

interface Follower {
  key: string;
  controller: AbortController;
  handle?: ServiceHandle;
  refresh?: Promise<void> | undefined;
  again: boolean;
}

/** Projects source-owned requests into notification history. Never owns their execution. */
export class RequestNotifications {
  private readonly followers = new Map<string, Follower>();
  private readonly work = new Set<Promise<unknown>>();
  private readonly executing = new Set<string>();
  private readonly owned = AsyncResource.bind(<T>(operation: () => T) =>
    operation(),
  );
  constructor(
    private readonly host: PluginContext,
    private readonly notifications: NotificationService,
  ) {}

  refresh() {
    if (
      !this.host
        .catalog!.list()
        .some(
          (entry) =>
            entry.manifest.id === this.host.pluginId && entry.available,
        )
    )
      return;
    const sources = this.host
      .catalog!.list()
      .filter(
        (entry) =>
          entry.enabled && (entry.available || entry.state === "inactive"),
      );
    const live = new Set<string>();
    for (const source of sources) {
      const services = Object.entries(source.manifest.provides ?? {}).filter(
        ([, item]) =>
          item.contract === NOTIFICATION_REQUESTS.contract &&
          item.apiVersion === NOTIFICATION_REQUESTS.apiVersion,
      );
      if (services.length !== 1) continue;
      live.add(source.manifest.id);
      const key = `${source.generation}:${services[0]![0]}`;
      if (this.followers.get(source.manifest.id)?.key === key) continue;
      this.followers.get(source.manifest.id)?.controller.abort();
      const follower: Follower = {
        key,
        controller: new AbortController(),
        again: false,
      };
      this.followers.set(source.manifest.id, follower);
      const signal = AbortSignal.any([
        this.host.signal,
        follower.controller.signal,
      ]);
      const work = this.owned(async () => {
        follower.handle = await this.host.selectService!(
          "requests",
          { provider: source.manifest.id, service: services[0]![0] },
          { signal },
        );
        const events = follower.handle.subscribe("changed", { signal });
        try {
          // Subscribe before the snapshot so an answer during loading cannot be lost.
          const first = events.next();
          void first.catch(() => {});
          await this.sync(source.manifest.id, source.manifest.name, follower);
          let event = await first;
          while (!event.done) {
            await this.sync(source.manifest.id, source.manifest.name, follower);
            event = await events.next();
          }
        } finally {
          await events.return?.().catch(() => {});
        }
      }).catch((error) => {
        // A failed event stream must be rebound on the next refresh.
        if (this.followers.get(source.manifest.id) === follower) {
          follower.controller.abort();
          this.followers.delete(source.manifest.id);
        }
        throw error;
      });
      this.track(work, signal);
    }
    for (const [source, follower] of this.followers) {
      if (live.has(source)) continue;
      follower.controller.abort();
      this.followers.delete(source);
    }
    this.track(this.expireUnavailable(live), this.host.signal);
  }

  private track(work: Promise<unknown>, signal: AbortSignal) {
    this.work.add(work);
    void work
      .catch((error) => {
        if (!signal.aborted)
          console.warn("Inbox request source is unavailable", error);
      })
      .finally(() => this.work.delete(work));
  }

  private sync(
    source: string,
    label: string,
    follower: Follower,
  ): Promise<void> {
    follower.again = true;
    if (follower.refresh) return follower.refresh;
    const work = (async () => {
      do {
        follower.again = false;
        const signal = AbortSignal.any([
          this.host.signal,
          follower.controller.signal,
        ]);
        const items = (await follower.handle!.call(
          "list",
          {},
          { signal },
        )) as NotificationRequestItem[];
        signal.throwIfAborted();
        if (!Array.isArray(items))
          throw new Error("Invalid request source snapshot");
        const keys = new Set<string>();
        for (const item of items) {
          if (
            !item.input?.request ||
            !item.input.key ||
            item.input.pending !== true ||
            item.input.target?.type !== "conversation" ||
            item.input.target.sessionId !== item.sessionId
          )
            throw new Error("Invalid request binding");
          keys.add(JSON.stringify([item.projectId, item.input.key]));
          await this.notifications.publish(
            source,
            label,
            item.input,
            item.projectId,
            () => !signal.aborted && this.followers.get(source) === follower,
          );
        }
        await this.notifications.mutate((next) => {
          if (signal.aborted || this.followers.get(source) !== follower) return;
          for (const item of next.items) {
            if (item.source !== source || !item.pending || !item.request)
              continue;
            if (!keys.has(JSON.stringify([item.projectId, item.key]))) {
              item.pending = false;
              item.resolution = item.checking ? "expired" : "resolved";
            }
            item.checking = false;
          }
        });
      } while (follower.again && !follower.controller.signal.aborted);
    })();
    follower.refresh = work.finally(() => {
      follower.refresh = undefined;
    });
    return follower.refresh;
  }

  private async expireUnavailable(live: Set<string>) {
    if (
      !this.notifications
        .snapshot()
        .items.some(
          (item) => item.pending && item.request && !live.has(item.source),
        )
    )
      return;
    await this.notifications.mutate((next) => {
      for (const item of next.items)
        if (item.pending && item.request && !live.has(item.source)) {
          item.pending = false;
          item.checking = false;
          item.resolution = "expired";
        }
    });
  }

  async respond(
    id: string,
    version: number,
    value: boolean | string | null,
    signal: AbortSignal,
  ) {
    if (this.executing.has(id))
      throw new Error("This request is already being processed");
    const item = this.notifications
      .snapshot()
      .items.find((item) => item.id === id);
    if (
      !item?.pending ||
      item.checking ||
      !item.request ||
      (item.version ?? 1) !== version
    )
      throw new Error(
        "This request has ended. Refresh the Inbox to check its status.",
      );
    const source = this.followers.get(item.source);
    if (!source?.handle)
      throw new Error("Open the original conversation to check this request.");
    this.executing.add(id);
    try {
      const scope = {
        signal: AbortSignal.any([
          signal,
          this.host.signal,
          source.controller.signal,
        ]),
        ...(item.projectId ? { projectId: item.projectId } : {}),
        ...(item.target && "sessionId" in item.target
          ? { sessionId: item.target.sessionId }
          : {}),
      };
      await source.handle.call(
        "respond",
        { id: item.request.id, runId: item.request.runId, value },
        scope,
      );
      await this.sync(item.source, item.sourceLabel, source);
    } finally {
      this.executing.delete(id);
    }
  }

  async recheck() {
    this.refresh();
    await Promise.all(
      [...this.followers]
        .filter(([, item]) => item.handle)
        .map(([source, item]) =>
          this.sync(
            source,
            this.notifications
              .snapshot()
              .items.find((notice) => notice.source === source)?.sourceLabel ??
              "Yomni",
            item,
          ),
        ),
    );
  }
  async close() {
    for (const follower of this.followers.values()) follower.controller.abort();
    this.followers.clear();
    await Promise.allSettled([...this.work]);
  }
}
