import { join } from "node:path";
import { AsyncResource } from "node:async_hooks";
import { z } from "zod";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type {
  NotificationActionValues,
  NotificationChanged,
  NotificationInput,
  NotificationNavigation,
  NotificationPreferences,
  NotificationRecord,
  NotificationViewContext,
  NativeNotificationEvent,
} from "@yomni/contracts/notifications-entry";
import {
  NATIVE_NOTIFICATIONS,
  NOTIFICATION_ACTIONS,
} from "@yomni/contracts/notifications-entry";
import { NotificationService } from "./notification-service";
import { NotificationStore } from "./notification-store";
import { NotificationPresentations } from "./presentations";
import { notificationDelivery, suppressReminder } from "./notification-policy";
import { ActivityNotifications } from "./activity-notifications";
import { RequestNotifications } from "./request-notifications";
import { isSnoozed } from "../shared/inbox-state";

export const clientIdSchema = z.string().min(1).max(200);
export const anchorSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
  })
  .strict();
const preferencesSchema = z
  .object({
    desktop: z.boolean(),
    sound: z.boolean(),
    doNotDisturb: z.boolean(),
    quietUntil: z.number().int().positive().safe().optional(),
    mutedKinds: z
      .array(z.enum(["question", "approval", "result", "message"]))
      .max(4)
      .optional(),
    mutedSources: z.array(z.string().max(200)).max(200),
  })
  .strict();
const viewSchema = z
  .object({
    clientId: clientIdSchema,
    focused: z.boolean(),
    visible: z.boolean(),
    projectId: z.string().optional(),
    sessionId: z.string().optional(),
  })
  .strict();

interface InboxSelection {
  version: number;
  sourceProject: string | undefined;
  targetProject: string | undefined;
  signal: AbortSignal;
}

export class NotificationsOwner {
  private readonly nativeOperation = AsyncResource.bind(
    <T>(operation: () => T) => operation(),
  );
  readonly store: NotificationStore;
  readonly service: NotificationService;
  readonly presentations: NotificationPresentations;
  private readonly activity: ActivityNotifications;
  readonly requests: RequestNotifications;
  private readonly changes = new Set<(change: NotificationChanged) => void>();
  private readonly navigations = new Set<
    (value: NotificationNavigation) => void
  >();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly native = new Map<string, boolean>();
  private readonly reminded = new Map<string, number>();
  private readonly sourceGenerations = new Map<string, string>();
  private nativeKey = "";
  private nativeController: AbortController | undefined;
  private readonly nativeReaders = new Set<Promise<void>>();
  constructor(private readonly host: PluginContext) {
    this.store = new NotificationStore(
      join(host.storagePath, "notifications.json"),
    );
    this.service = new NotificationService(
      this.store,
      (item, action, values, signal) =>
        this.action(item, action, values, signal),
    );
    this.presentations = new NotificationPresentations(this.service);
    this.activity = new ActivityNotifications(host, this.service);
    this.requests = new RequestNotifications(host, this.service);
    this.service.isViewed = (input, projectId) =>
      this.presentations.isViewed(input, projectId);
    const off = this.service.subscribe((snapshot, notice) => {
      this.scheduleResume(snapshot.preferences);
      this.presentations.changed(snapshot);
      host.invalidateUi?.();
      for (const id of this.sourceGenerations.keys())
        if (!snapshot.items.some((item) => item.id === id && item.pending))
          this.sourceGenerations.delete(id);
      for (const callback of this.changes)
        callback({ snapshot, ...(notice ? { notice } : {}) });
      this.track(
        this.nativeOperation(() => this.deliverNative(snapshot, notice)),
      );
    });
    host.lifetime.defer(async () => {
      off();
      clearTimeout(this.resumeTimer);
      await this.activity.close();
      await this.requests.close();
      this.nativeController?.abort();
      await Promise.allSettled([...this.nativeReaders]);
      await Promise.allSettled([...this.pending]);
      this.presentations.dispose();
      this.changes.clear();
      this.navigations.clear();
      this.sourceGenerations.clear();
      await this.service.close();
    });
  }
  private track(promise: Promise<unknown>) {
    this.pending.add(promise);
    void promise
      .catch((error) => {
        if (!this.host.signal.aborted)
          console.warn("Notification presentation is unavailable", error);
      })
      .finally(() => this.pending.delete(promise));
  }
  async initialize() {
    await this.store.initialize();
    this.scheduleResume(this.service.snapshot().preferences);
    if (this.service.snapshot().items.some((item) => item.pending))
      await this.service.mutate((next) => {
        for (const item of next.items)
          if (item.pending) {
            if (item.request) item.checking = true;
            else {
              item.pending = false;
              item.resolution = "expired";
            }
          }
      });
    this.followNative();
    this.activity.refresh();
    this.requests.refresh();
    this.service.startSnoozeExpiry(() => this.requests.recheck());
    const watching = (async () => {
      try {
        for await (const _revision of this.host.catalog!.changes(
          this.host.signal,
        )) {
          this.followNative();
          this.activity.refresh();
          this.requests.refresh();
          this.track(this.settleStoppedSources());
        }
      } catch (error) {
        if (!this.host.signal.aborted)
          console.warn(
            "Native notification availability is unavailable",
            error,
          );
      }
    })();
    this.host.lifetime.defer(() => watching);
  }
  private async settleStoppedSources() {
    const entries = new Map(
      this.host.catalog!.list().map((entry) => [entry.manifest.id, entry]),
    );
    const stopped = this.service
      .snapshot()
      .items.filter(
        (item) =>
          item.pending &&
          !item.request &&
          item.source !== this.host.pluginId &&
          (!entries.get(item.source)?.available ||
            (this.sourceGenerations.has(item.id) &&
              this.sourceGenerations.get(item.id) !==
                String(entries.get(item.source)?.generation))),
      );
    if (!stopped.length) return;
    await this.service.mutate((next) => {
      for (const item of next.items)
        if (stopped.some((record) => record.id === item.id)) {
          item.pending = false;
          item.body =
            "The source stopped. Open the original conversation to check its status.";
        }
    });
  }
  private followNative() {
    if (
      !this.host
        .catalog!.list()
        .some(
          (entry) =>
            entry.manifest.id === this.host.pluginId && entry.available,
        )
    )
      return;
    const providers = this.host
      .catalog!.list()
      .filter(
        (entry) =>
          entry.available &&
          Object.values(entry.manifest.provides ?? {}).some(
            (value) =>
              value.contract === NATIVE_NOTIFICATIONS.contract &&
              value.apiVersion === NATIVE_NOTIFICATIONS.apiVersion,
          ),
      );
    const key = providers
      .map((entry) => `${entry.manifest.id}:${entry.generation}`)
      .sort()
      .join(";");
    if (key === this.nativeKey) return;
    this.nativeKey = key;
    this.nativeController?.abort();
    const native = this.host.services?.nativeNotifications;
    if (native && key) {
      const controller = new AbortController();
      this.nativeController = controller;
      const events = native.subscribe("event", {
        signal: AbortSignal.any([this.host.signal, controller.signal]),
      });
      const reading = (async () => {
        try {
          for await (const raw of events) {
            const event = raw as NativeNotificationEvent;
            if (event.type === "click") await this.open(event.id);
            else this.native.delete(event.id);
          }
        } catch (error) {
          if (!this.host.signal.aborted && !controller.signal.aborted)
            console.warn("Native notification events are unavailable", error);
        } finally {
          try {
            await events.return?.();
          } catch {
            /* provider stopped */
          }
        }
      })();
      this.nativeReaders.add(reading);
      void reading
        .finally(() => this.nativeReaders.delete(reading))
        .catch(() => {});
    }
  }
  onChanged(callback: (change: NotificationChanged) => void) {
    this.changes.add(callback);
    return () => this.changes.delete(callback);
  }
  onNavigate(callback: (value: NotificationNavigation) => void) {
    this.navigations.add(callback);
    return () => this.navigations.delete(callback);
  }
  settings(clientId: string) {
    this.presentations.close(clientId);
    for (const callback of this.navigations)
      callback({
        clientId,
        target: { type: "settings", section: "notifications" },
      });
  }
  async publish(input: NotificationInput, context: ServiceCallContext) {
    if (
      context.sessionId &&
      input.target &&
      "sessionId" in input.target &&
      input.target.sessionId !== context.sessionId
    )
      throw new Error(
        "Choose the notification's current conversation before publishing",
      );
    const source = this.host
      .catalog!.list()
      .find((entry) => entry.manifest.id === context.caller);
    if (!source)
      throw new Error("Enable the notification source before publishing");
    const notice = await this.service.publish(
      context.caller,
      source.manifest.name,
      input,
      context.projectId,
    );
    if (notice.pending && notice.interaction)
      this.sourceGenerations.set(notice.id, String(source.generation));
    return notice;
  }
  async open(
    id: string,
    clientId?: string,
    inbox?: InboxSelection,
  ): Promise<NotificationNavigation | undefined> {
    const checkView = () => {
      if (!inbox) return;
      inbox.signal.throwIfAborted();
      this.host.signal.throwIfAborted();
      if (!clientId || !this.presentations.isCurrent(clientId, inbox.sourceProject))
        throw new Error("Open the Inbox in the current window and try again.");
    };
    // A queued change can replace a notification between the click and the
    // write. Validate the version and read the target in the same transaction.
    const selected = await this.readTarget(id, inbox, checkView);
    if (!selected) return;
    checkView();
    const navigation = clientId ? { ...selected, clientId } : selected;
    if (clientId) this.presentations.close(clientId);
    for (const callback of this.navigations) callback(navigation);
    return navigation;
  }
  private async readTarget(id: string, inbox: InboxSelection | undefined, checkView: () => void) {
    let target: NotificationNavigation | undefined;
    await this.service.mutate((next) => {
      checkView();
      const item = next.items.find((item) => item.id === id);
      if (inbox && (
        !item?.target || !("sessionId" in item.target) ||
        item.projectId !== inbox.targetProject || (item.version ?? 1) !== inbox.version
      )) throw new Error("This item changed. Refresh the Inbox and try again.");
      if (!item?.target) return;
      item.read = true;
      target = {
        ...(item.projectId ? { projectId: item.projectId } : {}),
        target: structuredClone(item.target),
      };
    });
    return target;
  }
  async change(
    id: string,
    operation: "read" | "remove" | "open",
    clientId?: string,
  ) {
    if (operation === "open") return this.open(id, clientId);
    await this.service.mutate((next) => {
      const item = next.items.find((item) => item.id === id);
      if (!item) return;
      if (operation === "remove" && item.pending)
        throw new Error(
          "Resolve this pending message in its conversation before removing it",
        );
      if (operation === "read") item.read = true;
      else next.items = next.items.filter((item) => item.id !== id);
    });
  }
  readAll() {
    return this.service.mutate((next) => {
      for (const item of next.items) item.read = true;
    });
  }
  clearRead() {
    return this.service.mutate((next) => {
      next.items = next.items.filter((item) => !item.read || item.pending);
    });
  }
  private resumeTimer: ReturnType<typeof setTimeout> | undefined;
  private scheduleResume(preferences: NotificationPreferences) {
    clearTimeout(this.resumeTimer);
    const until = preferences.quietUntil;
    if (!preferences.doNotDisturb || !until || this.host.signal.aborted) return;
    this.resumeTimer = setTimeout(
      () => {
        if (this.host.signal.aborted) return;
        if (Date.now() < until)
          return this.scheduleResume(this.service.snapshot().preferences);
        this.track(
          this.nativeOperation(() =>
            this.service.mutate((state) => {
              if (state.preferences.quietUntil !== until) return;
              state.preferences.doNotDisturb = false;
              delete state.preferences.quietUntil;
            }),
          ),
        );
      },
      Math.min(2147483647, Math.max(0, until - Date.now())),
    );
  }
  preferences(raw: unknown) {
    const value: NotificationPreferences = preferencesSchema.parse(raw);
    if (!value.doNotDisturb) delete value.quietUntil;
    return this.service.mutate((next) => {
      next.preferences = value;
    });
  }
  context(raw: unknown) {
    return this.presentations.context(
      viewSchema.parse(raw) as NotificationViewContext,
    );
  }
  private async action(
    item: NotificationRecord,
    id: string,
    values: NotificationActionValues,
    signal: AbortSignal,
  ) {
    const source = this.host
      .catalog!.list()
      .find(
        (entry) =>
          entry.manifest.id === item.source &&
          entry.enabled &&
          (entry.available || entry.state === "inactive"),
      );
    const services = Object.entries(source?.manifest.provides ?? {}).filter(
      ([service, value]) =>
        service.startsWith(item.source + ".") &&
        value.contract === NOTIFICATION_ACTIONS.contract &&
        value.apiVersion === NOTIFICATION_ACTIONS.apiVersion &&
        (value.transport ?? "clone") === "clone",
    );
    if (services.length !== 1)
      throw new Error(
        "Enable the notification source and open the original conversation to continue",
      );
    if (this.sourceGenerations.get(item.id) !== String(source!.generation))
      throw new Error(
        "This action has ended. Open the original conversation to continue",
      );
    const scope = {
      signal,
      ...(item.projectId ? { projectId: item.projectId } : {}),
      ...(item.target && "sessionId" in item.target
        ? { sessionId: item.target.sessionId }
        : {}),
    };
    const handle = await this.host.selectService!(
      "actions",
      { provider: item.source, service: services[0]![0] },
      scope,
    );
    await handle.call("invoke", { id, notificationId: item.id, values }, scope);
  }
  private async deliverNative(
    snapshot: NotificationChanged["snapshot"],
    notice?: NotificationRecord,
  ) {
    let handle = this.host.services?.nativeNotifications;
    if (!handle && notice && !this.host.signal.aborted) {
      const providers = this.host
        .catalog!.list()
        .filter(
          (entry) =>
            entry.enabled && (entry.available || entry.state === "inactive"),
        )
        .flatMap((entry) =>
          Object.entries(entry.manifest.provides ?? {})
            .filter(
              ([, value]) =>
                value.contract === NATIVE_NOTIFICATIONS.contract &&
                value.apiVersion === NATIVE_NOTIFICATIONS.apiVersion,
            )
            .map(([service]) => ({ provider: entry.manifest.id, service })),
        );
      if (providers.length === 1)
        handle = await this.host.selectService!(
          "nativeNotifications",
          providers[0]!,
          { signal: this.host.signal },
        );
      this.followNative();
    }
    if (!handle || this.host.signal.aborted) return;
    for (const [id, pending] of this.native) {
      const item = snapshot.items.find((item) => item.id === id);
      if (
        !item ||
        suppressReminder(item, snapshot.preferences) ||
        isSnoozed(item) ||
        (item.read && !item.pending) ||
        (pending && !item.pending)
      ) {
        await handle.call("close", { id });
        this.native.delete(id);
      }
    }
    if (
      !notice ||
      notificationDelivery(notice, snapshot.preferences, {
        focused: this.service.isViewed?.(notice, notice.projectId) ?? false,
        ...(notice.projectId ? { projectId: notice.projectId } : {}),
        ...(notice.target && "sessionId" in notice.target
          ? { sessionId: notice.target.sessionId }
          : {}),
      }) === "none"
    )
      return;
    const now = Date.now();
    if (now - (this.reminded.get(notice.source) ?? 0) < 1000) return;
    this.reminded.set(notice.source, now);
    const result = await handle.call("supported", {});
    if (!result) return;
    await handle.call("show", {
      id: notice.id,
      title: notice.title,
      body: `${notice.sourceLabel} · Open Yomni for details`,
      silent: !snapshot.preferences.sound,
    });
    this.native.set(notice.id, notice.pending);
  }
}
