export type {
  NotificationInput,
  NotificationRecord,
  NotificationTarget,
  NotificationInteraction,
  NotificationActionValues,
  NotificationPreferences,
  NotificationSnapshot,
} from "@anypal/contracts/notifications-entry";
export * from "@anypal/contracts/notifications-entry";
import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type {
  NotificationInput,
  NotificationRecord,
  NotificationActionValues,
  NotificationPreferences,
  NotificationSnapshot,
  NotificationChanged,
  NotificationPresentation,
  NotificationNavigation,
  NotificationViewContext,
  NotificationAnchor,
} from "@anypal/contracts/notifications-entry";

export interface NotificationHandles {
  readonly query: ServiceHandle;
  readonly management?: ServiceHandle;
  readonly publisher?: ServiceHandle;
}
export class NotificationPublisherClient {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new NotificationPublisherClient(this.handle, scope);
  }
  publish(input: NotificationInput) {
    return this.handle.call(
      "publish",
      input,
      this.scope,
    ) as Promise<NotificationRecord>;
  }
  update(
    id: string,
    patch: Partial<Pick<NotificationInput, "title" | "body" | "pending">>,
  ) {
    return this.handle.call(
      "update",
      { id, patch },
      this.scope,
    ) as Promise<void>;
  }
  settle(key: string) {
    return this.handle.call("settle", { key }, this.scope) as Promise<void>;
  }
}
export class NotificationPendingClient {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope: ServiceCallScope & { readonly signal: AbortSignal },
  ) {}
  async open(
    input: NotificationInput,
  ): Promise<{ readonly notice: NotificationRecord; close(): Promise<void> }> {
    this.scope.signal.throwIfAborted();
    const controller = new AbortController();
    const events = this.handle.stream(
      "publish",
      { ...input, pending: true },
      {
        ...this.scope,
        signal: AbortSignal.any([this.scope.signal, controller.signal]),
      },
    );
    const first = await events.next();
    if (first.done)
      throw new Error("The notification source stopped before publishing");
    const reading = (async () => {
      try {
        for await (const _value of events) {
          /* owned until cancellation or close */
        }
      } catch {
        /* source or caller stopped */
      }
    })();
    let closing: Promise<void> | undefined;
    return {
      notice: first.value as NotificationRecord,
      close: () =>
        (closing ??= (async () => {
          controller.abort();
          try {
            await events.return?.();
          } catch {
            /* already closed */
          }
          await reading;
        })()),
    };
  }
}
/** Browser-safe ordinary service client; native window presentation is supplied by its page. */
export class NotificationsClient {
  constructor(
    private readonly handles: NotificationHandles,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope) {
    return new NotificationsClient(this.handles, scope);
  }
  private call<T>(
    group: keyof NotificationHandles,
    method: string,
    input: unknown = {},
  ): Promise<T> {
    const handle = this.handles[group];
    if (!handle)
      return Promise.reject(
        new Error(
          "Enable Notifications and grant access to this operation before continuing",
        ),
      );
    return handle.call(method, input, this.scope) as Promise<T>;
  }
  snapshot() {
    return this.call<NotificationSnapshot>("query", "snapshot");
  }
  overlay(clientId: string) {
    return this.call<NotificationPresentation>("query", "overlay", {
      clientId,
    });
  }
  publish(input: NotificationInput) {
    return this.call<NotificationRecord>("publisher", "publish", input);
  }
  update(
    id: string,
    patch: Partial<Pick<NotificationInput, "title" | "body" | "pending">>,
  ) {
    return this.call<void>("publisher", "update", { id, patch });
  }
  settle(key: string) {
    return this.call<void>("publisher", "settle", { key });
  }
  action(id: string, actionId: string, values: NotificationActionValues) {
    return this.call<void>("management", "action", { id, actionId, values });
  }
  change(id: string, operation: "read" | "remove" | "open", clientId?: string) {
    return this.call<NotificationNavigation | undefined>(
      "management",
      "change",
      { id, operation, ...(clientId ? { clientId } : {}) },
    );
  }
  readAll() {
    return this.call<void>("management", "readAll");
  }
  clearRead() {
    return this.call<void>("management", "clearRead");
  }
  preferences(value: NotificationPreferences) {
    return this.call<void>("management", "preferences", value);
  }
  context(value: NotificationViewContext) {
    return this.call<void>("management", "context", value);
  }
  center(clientId: string, open: boolean, anchor?: NotificationAnchor) {
    return this.call<void>("management", "center", {
      clientId,
      open,
      ...(anchor ? { anchor } : {}),
    });
  }
  preview(clientId: string, open: boolean, anchor?: NotificationAnchor) {
    return this.call<void>("management", "preview", {
      clientId,
      open,
      ...(anchor ? { anchor } : {}),
    });
  }
  dismiss(clientId: string, id?: string) {
    return this.call<void>("management", "dismiss", {
      clientId,
      ...(id ? { id } : {}),
    });
  }
  fitBanner(clientId: string, height: number) {
    return this.call<void>("management", "fitBanner", { clientId, height });
  }
  settings(clientId: string) {
    return this.call<void>("management", "settings", { clientId });
  }
  releaseContext(clientId: string) {
    return this.call<void>("management", "releaseContext", { clientId });
  }
  changes(scope?: ServiceCallScope) {
    return this.handles.query.subscribe("changed", {
      ...this.scope,
      ...scope,
    }) as AsyncIterableIterator<NotificationChanged>;
  }
  presentations(scope?: ServiceCallScope) {
    return this.handles.query.subscribe("presentation", {
      ...this.scope,
      ...scope,
    }) as AsyncIterableIterator<NotificationPresentation>;
  }
  navigations(scope?: ServiceCallScope) {
    return this.handles.query.subscribe("navigate", {
      ...this.scope,
      ...scope,
    }) as AsyncIterableIterator<NotificationNavigation>;
  }
}
