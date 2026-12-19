import { randomUUID } from "node:crypto";
import { AsyncResource } from "node:async_hooks";
import { z } from "zod";
import type {
  NotificationInput,
  NotificationRecord,
  NotificationSnapshot,
  NotificationActionValues,
} from "@yomni/contracts";
import { NotificationStore } from "./notification-store";
import {
  isInboxItemActive,
  isSnoozed,
  snoozeMinutes,
  type SnoozePreset,
} from "../shared/inbox-state";

export const notificationTargetSchema = z.discriminatedUnion("type", [
  z
    .object({ type: z.literal("conversation"), sessionId: z.string().uuid() })
    .strict(),
  z
    .object({
      type: z.literal("file"),
      path: z
        .string()
        .min(1)
        .max(2000)
        .refine(
          (path) =>
            !/^(?:[A-Za-z]:|[\\/])/.test(path) &&
            !path.includes("\0") &&
            !path
              .split(/[\\/]/)
              .some((part) => part === ".." || part.toLowerCase() === ".git"),
          "Expected a workspace-relative file path",
        ),
      sessionId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("panel"),
      id: z.string().min(1).max(200),
      resource: z.string().max(2000).optional(),
      sessionId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("settings"),
      section: z.enum(["general", "notifications", "plugins"]),
    })
    .strict(),
]);
export const notificationInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    body: z.string().max(4000),
    key: z.string().min(1).max(200).optional(),
    level: z.enum(["info", "success", "warning", "error"]).optional(),
    pending: z.boolean().optional(),
    kind: z.enum(["question", "approval", "result", "message"]).optional(),
    request: z
      .object({
        id: z.string().min(1).max(200),
        runId: z.string().min(1).max(200),
        questions: z
          .array(
            z.object({
              id: z.string().min(1).max(100),
              title: z.string().min(1).max(2000),
              options: z
                .array(
                  z.object({
                    id: z.string().min(1).max(100),
                    title: z.string().min(1).max(200),
                    description: z.string().max(1000).optional(),
                  }),
                )
                .max(16),
              multiSelect: z.boolean().optional(),
              allowOther: z.boolean().optional(),
              skippable: z.boolean().optional(),
              freeText: z.boolean().optional(),
              attachmentDraftId: z.string().uuid().optional(),
            }),
          )
          .min(1)
          .max(12)
          .optional(),
        detail: z.string().max(32000).optional(),
      })
      .strict()
      .optional(),
    target: notificationTargetSchema.optional(),
    interaction: z
      .object({
        options: z
          .array(
            z
              .object({
                id: z.string().min(1).max(200),
                label: z.string().min(1).max(200),
              })
              .strict(),
          )
          .max(8)
          .optional(),
        multiple: z.boolean().optional(),
        input: z
          .object({
            label: z.string().min(1).max(200),
            placeholder: z.string().max(200).optional(),
            maxLength: z.number().int().min(1).max(4000).optional(),
          })
          .strict()
          .optional(),
        actions: z
          .array(
            z
              .object({
                id: z.string().min(1).max(200),
                label: z.string().min(1).max(100),
                variant: z.enum(["primary", "secondary", "danger"]).optional(),
              })
              .strict(),
          )
          .min(1)
          .max(4),
      })
      .strict()
      .refine(
        (value) =>
          new Set(value.actions.map((action) => action.id)).size ===
            value.actions.length &&
          new Set(value.options?.map((option) => option.id)).size ===
            (value.options?.length ?? 0),
        "Duplicate interaction IDs",
      )
      .optional(),
  })
  .strict()
  .refine(
    (value) => !value.interaction || value.pending === true,
    "Interactive notifications must be pending",
  );

/** Persistence and ownership are independent of UI and OS delivery. */
export class NotificationService {
  projectLabel?: (projectId: string) => string;
  /** Viewed requests stay actionable in history without creating a redundant unread badge. */
  isViewed?: (input: NotificationInput, projectId?: string) => boolean;
  private listeners = new Set<
    (snapshot: NotificationSnapshot, notice?: NotificationRecord) => void
  >();
  private rates = new Map<string, number[]>();
  private actions = new Map<
    string,
    (values: NotificationActionValues) => void | Promise<void>
  >();
  private executing = new Set<string>();
  private snoozeTimer: ReturnType<typeof setTimeout> | undefined;
  private snoozeWork: Promise<void> | undefined;
  private recheckSnoozedRequests: (() => Promise<void>) | undefined;
  private expiryActive = false;
  private readonly onSnoozeDeadline = AsyncResource.bind(() => {
    this.snoozeTimer = undefined;
    let retryDelay = 0;
    this.snoozeWork = this.expireSnoozes()
      .catch((error) => {
        if (!this.expiryActive) return;
        console.warn("Inbox snoozes could not be resumed", error);
        retryDelay = 1000;
      })
      .finally(() => {
        this.snoozeWork = undefined;
        this.scheduleSnoozes(this.snapshot(), retryDelay);
      });
  });
  private actionKey(source: string, projectId: string | undefined, id: string) {
    return JSON.stringify([source, projectId, id]);
  }
  onAction(
    source: string,
    id: string,
    handler: (values: NotificationActionValues) => void | Promise<void>,
    projectId?: string,
  ) {
    z.string().min(1).max(200).parse(id);
    const key = this.actionKey(source, projectId, id);
    if (this.actions.has(key))
      throw Error("Notification action already registered");
    this.actions.set(key, handler);
    return () => {
      if (this.actions.get(key) === handler) this.actions.delete(key);
    };
  }
  async action(
    id: string,
    actionId: string,
    raw: NotificationActionValues,
    signal = new AbortController().signal,
  ) {
    const values = z
      .object({
        selected: z.array(z.string().max(200)).max(8),
        text: z.string().max(4000),
      })
      .strict()
      .parse(raw);
    const item = this.snapshot().items.find((item) => item.id === id);
    const interaction = item?.interaction;
    if (
      !item?.pending ||
      !interaction?.actions.some((action) => action.id === actionId)
    )
      throw Error(
        "This action has ended; open the original conversation to continue",
      );
    if (
      new Set(values.selected).size !== values.selected.length ||
      values.selected.some(
        (id) => !interaction.options?.some((option) => option.id === id),
      ) ||
      (!interaction.multiple && values.selected.length > 1) ||
      values.text.length > (interaction.input?.maxLength ?? 0)
    )
      throw Error("Invalid notification action values");
    const handler = this.actions.get(
      this.actionKey(item.source, item.projectId, actionId),
    );
    if (!handler && !this.deliverAction)
      throw Error(
        "Enable the notification source and open the original conversation to continue",
      );
    if (this.executing.has(id))
      throw Error("This action is already being processed");
    this.executing.add(id);
    try {
      if (handler) await handler(values);
      else await this.deliverAction!(item, actionId, values, signal);
    } finally {
      this.executing.delete(id);
    }
  }
  constructor(
    readonly store: NotificationStore,
    private readonly deliverAction?: (
      record: NotificationRecord,
      action: string,
      values: NotificationActionValues,
      signal: AbortSignal,
    ) => Promise<void>,
  ) {}
  async close() {
    this.expiryActive = false;
    clearTimeout(this.snoozeTimer);
    await this.snoozeWork;
    this.actions.clear();
    this.listeners.clear();
    await this.store.close();
  }
  async markConversationRead(
    projectId: string | undefined,
    sessionId: string,
  ): Promise<void> {
    const matches = (item: NotificationRecord) =>
      !item.read &&
      item.projectId === projectId &&
      (item.target?.type === "conversation" || item.target?.type === "panel") &&
      item.target.sessionId === sessionId;
    if (!this.snapshot().items.some(matches)) return;
    await this.mutate((next) => {
      for (const item of next.items) if (matches(item)) item.read = true;
    });
  }
  subscribe(
    listener: (
      snapshot: NotificationSnapshot,
      notice?: NotificationRecord,
    ) => void,
  ) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  snapshot() {
    return this.store.snapshot();
  }
  startSnoozeExpiry(recheck?: () => Promise<void>) {
    this.recheckSnoozedRequests = recheck;
    this.expiryActive = true;
    this.scheduleSnoozes(this.snapshot());
  }
  private snoozeDeadline(item: NotificationRecord) {
    if (item.checking || !isSnoozed(item)) return Infinity;
    return Date.parse(item.snoozedUntil!) || 0;
  }
  private scheduleSnoozes(snapshot: NotificationSnapshot, retryDelay = 0) {
    if (!this.expiryActive || this.snoozeWork) return;
    clearTimeout(this.snoozeTimer);
    this.snoozeTimer = undefined;
    const deadline = snapshot.items.reduce(
      (earliest, item) => Math.min(earliest, this.snoozeDeadline(item)),
      Infinity,
    );
    if (!Number.isFinite(deadline)) return;
    this.snoozeTimer = setTimeout(
      this.onSnoozeDeadline,
      Math.min(2_147_483_647, Math.max(retryDelay, deadline - Date.now())),
    );
    this.snoozeTimer.unref();
  }
  private async expireSnoozes() {
    const cutoff = Date.now();
    const due = (item: NotificationRecord) =>
      this.snoozeDeadline(item) <= cutoff;
    const items = this.snapshot().items.filter(due);
    if (!items.length) return;
    if (items.some((item) => item.pending && item.request))
      await this.recheckSnoozedRequests?.();
    if (!this.expiryActive || !this.snapshot().items.some(due)) return;
    await this.mutate((next) => {
      for (const item of next.items) if (due(item)) this.changeSnooze(item);
    });
  }
  private changeSnooze(item: NotificationRecord, until?: string) {
    if (until === undefined) delete item.snoozedUntil;
    else item.snoozedUntil = until;
    item.version = (item.version ?? 1) + 1;
  }
  setSnooze(id: string, version: number, preset?: SnoozePreset) {
    return this.mutate((next) => {
      const item = next.items.find((notice) => notice.id === id);
      if (
        !item ||
        item.checking ||
        !isInboxItemActive(item) ||
        (item.version ?? 1) !== version ||
        !!item.snoozedUntil !== (preset === undefined)
      )
        throw new Error("This item changed. Refresh the Inbox and try again.");
      this.changeSnooze(
        item,
        preset === undefined
          ? undefined
          : new Date(Date.now() + snoozeMinutes[preset] * 60_000).toISOString(),
      );
    });
  }
  private emit(snapshot: NotificationSnapshot, notice?: NotificationRecord) {
    this.scheduleSnoozes(snapshot);
    for (const listener of this.listeners) {
      try {
        listener(snapshot, notice);
      } catch (error) {
        console.warn(
          "Notification delivery failed; message remains in history",
          error,
        );
      }
    }
  }
  async publish(
    source: string,
    sourceLabel: string,
    raw: NotificationInput,
    projectId?: string,
    isCurrent?: () => boolean,
  ) {
    const input = notificationInputSchema.parse(raw) as NotificationInput;
    let notice!: NotificationRecord;
    let fresh = false;
    const snapshot = await this.store.transact((next) => {
      if (isCurrent && !isCurrent())
        throw new Error("Notification source has changed");
      const existing =
        input.key &&
        next.items.find(
          (item) =>
            item.source === source &&
            item.projectId === projectId &&
            item.key === input.key,
        );
      if (existing) {
        if (input.request) {
          const newRequest =
            !existing.pending ||
            existing.request?.id !== input.request.id ||
            existing.request?.runId !== input.request.runId;
          const changed =
            !existing.pending ||
            JSON.stringify(existing.request) !== JSON.stringify(input.request);
          Object.assign(existing, input, { checking: false });
          delete existing.resolution;
          delete existing.resolvedAt;
          if (changed) {
            existing.version = (existing.version ?? 1) + 1;
            existing.read = false;
          }
          if (newRequest) delete existing.snoozedUntil;
        }
        notice = existing;
        return;
      }
      if (source !== "system") {
        const now = Date.now();
        const recent = (this.rates.get(source) ?? []).filter(
          (time) => now - time < 60_000,
        );
        if (recent.length >= 60)
          throw Error("Notification publish limit exceeded (60/minute)");
        this.rates.set(source, [...recent, now]);
      }
      if (
        next.items.filter((item) => item.source === source && item.pending)
          .length >= 100
      )
        throw new Error("Too many pending notifications");
      notice = {
        ...input,
        id: randomUUID(),
        source,
        sourceLabel,
        projectId,
        ...(projectId && this.projectLabel
          ? { projectLabel: this.projectLabel(projectId) }
          : {}),
        createdAt: new Date().toISOString(),
        version: 1,
        read: this.isViewed?.(input, projectId) ?? false,
        pending: input.pending ?? false,
        level: input.level ?? "info",
      };
      next.items.push(notice);
      fresh = true;
    });
    if (snapshot) this.emit(snapshot, fresh ? notice : undefined);
    return structuredClone(notice);
  }
  async update(
    source: string,
    id: string,
    raw: Partial<Pick<NotificationInput, "title" | "body" | "pending">>,
    projectId?: string,
  ) {
    const patch = z
      .object({
        title: z.string().trim().min(1).max(200).optional(),
        body: z.string().max(4000).optional(),
        pending: z.boolean().optional(),
      })
      .strict()
      .parse(raw);
    const snapshot = await this.store.transact((next) => {
      const item = next.items.find(
        (item) =>
          item.id === id &&
          item.source === source &&
          item.projectId === projectId,
      );
      if (!item) throw new Error("Notification unavailable to this plugin");
      Object.assign(item, patch);
    });
    if (snapshot) this.emit(snapshot);
  }
  async mutate(operation: (next: NotificationSnapshot) => void) {
    const snapshot = await this.store.transact(operation);
    if (snapshot) this.emit(snapshot);
  }
  async settle(source: string, key: string, projectId?: string) {
    await this.mutate((next) => {
      for (const item of next.items)
        if (
          item.source === source &&
          item.key === key &&
          item.projectId === projectId
        )
          item.pending = false;
    });
  }
  async settleNotice(source: string, id: string, projectId?: string) {
    if (
      !this.snapshot().items.some(
        (item) =>
          item.id === id &&
          item.source === source &&
          item.projectId === projectId &&
          item.pending,
      )
    )
      return;
    await this.mutate((next) => {
      const item = next.items.find(
        (item) =>
          item.id === id &&
          item.source === source &&
          item.projectId === projectId,
      );
      if (item) item.pending = false;
    });
  }
}
