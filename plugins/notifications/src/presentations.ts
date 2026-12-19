import { suppressReminder } from "./notification-policy";
import type {
  NotificationAnchor,
  NotificationPresentation,
  NotificationViewContext,
  NotificationInput,
  NotificationRecord,
  NotificationSnapshot,
} from "@yomni/contracts/notifications-entry";
import type { NotificationService } from "./notification-service";
import { isSnoozed } from "../shared/inbox-state";

/** Per-page presentation is ephemeral. Durable notification truth remains in the store. */
export class NotificationPresentations {
  private readonly views = new Map<string, NotificationViewContext>();
  private readonly states = new Map<string, NotificationPresentation>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<
    (state: NotificationPresentation) => void
  >();
  constructor(private readonly service: NotificationService) {}
  subscribe(callback: (state: NotificationPresentation) => void) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }
  state(clientId: string): NotificationPresentation {
    return structuredClone(
      this.states.get(clientId) ?? {
        clientId,
        mode: "preview",
        visible: false,
        banners: [],
        queued: 0,
      },
    );
  }
  private emit(state: NotificationPresentation) {
    this.states.set(state.clientId, state);
    for (const listener of this.listeners) listener(structuredClone(state));
  }
  isViewed(input: NotificationInput, projectId?: string) {
    const target = input.target;
    return (
      !!target &&
      target.type === "conversation" &&
      [...this.views.values()].some(
        (view) =>
          view.focused &&
          view.visible &&
          view.projectId === projectId &&
          view.sessionId === target.sessionId,
      )
    );
  }
  isCurrent(clientId: string, projectId: string | undefined) {
    const view = this.views.get(clientId);
    return !!view && view.focused && view.visible && view.projectId === projectId;
  }
  context(value: NotificationViewContext) {
    this.views.set(value.clientId, structuredClone(value));
    if (value.focused && value.visible && value.sessionId)
      return this.service.markConversationRead(
        value.projectId,
        value.sessionId,
      );
    if (!value.focused) this.close(value.clientId);
  }
  private cancel(clientId: string) {
    clearTimeout(this.timers.get(clientId));
    this.timers.delete(clientId);
  }
  center(clientId: string, open: boolean, anchor?: NotificationAnchor) {
    this.cancel(clientId);
    if (!open) return this.close(clientId);
    this.emit({
      clientId,
      mode: "center",
      visible: true,
      ...(anchor ? { anchor } : {}),
      banners: [],
      queued: 0,
    });
  }
  preview(clientId: string, open: boolean, anchor?: NotificationAnchor) {
    this.cancel(clientId);
    const previous = this.state(clientId);
    if (open) {
      if (previous.visible) return;
      this.emit({
        clientId,
        mode: "preview",
        visible: true,
        ...(anchor ? { anchor } : {}),
        banners: [],
        queued: 0,
      });
    } else if (previous.mode === "preview") {
      this.timers.set(
        clientId,
        setTimeout(() => {
          this.timers.delete(clientId);
          if (this.state(clientId).mode === "preview") this.close(clientId);
        }, 180),
      );
    }
  }
  banner(clientId: string, item: NotificationRecord) {
    this.cancel(clientId);
    const previous = this.state(clientId);
    if (previous.visible && previous.mode !== "banner") return;
    const banners = [
      ...previous.banners.filter((record) => record.id !== item.id),
      item,
    ].slice(-3);
    this.emit({
      clientId,
      mode: "banner",
      visible: true,
      item: banners[0],
      banners,
      queued: Math.max(0, banners.length - 1),
    });
  }
  dismiss(clientId: string, id?: string) {
    const previous = this.state(clientId);
    const banners = id
      ? previous.banners.filter((record) => record.id !== id)
      : [];
    if (!banners.length) return this.close(clientId);
    this.emit({
      ...previous,
      item: banners[0],
      banners,
      queued: Math.max(0, banners.length - 1),
    });
  }
  changed(snapshot: NotificationSnapshot) {
    for (const [clientId, state] of this.states) {
      if (state.mode !== "banner") continue;
      const banners = state.banners.flatMap((item) => {
        const current = snapshot.items.find((record) => record.id === item.id);
        return current &&
          !suppressReminder(current,snapshot.preferences) &&
          !isSnoozed(current) &&
          (!current.read || current.pending) &&
          (!item.pending || current.pending)
          ? [current]
          : [];
      });
      if (!banners.length)
        this.close(clientId);
      else
        this.emit({
          ...state,
          item: banners[0],
          banners,
          queued: Math.max(0, banners.length - 1),
        });
    }
  }
  close(clientId: string) {
    this.cancel(clientId);
    this.emit({
      clientId,
      mode: "preview",
      visible: false,
      banners: [],
      queued: 0,
    });
  }
  fit(clientId: string, height: number) {
    const previous = this.state(clientId);
    if (previous.mode !== "center") this.emit({ ...previous, height });
  }
  release(clientId: string) {
    this.close(clientId);
    this.views.delete(clientId);
    this.states.delete(clientId);
  }
  dispose() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.views.clear();
    this.states.clear();
    this.listeners.clear();
  }
}
