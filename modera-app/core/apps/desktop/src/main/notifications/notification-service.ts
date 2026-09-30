import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  NotificationInput,
  NotificationRecord,
  NotificationSnapshot,
} from "@modera/contracts";
import { NotificationStore } from "./notification-store";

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
    target: notificationTargetSchema.optional(),
  })
  .strict();

/** Persistence and ownership are independent of UI and OS delivery. */
export class NotificationService {
  projectLabel?: (projectId: string) => string;
  private listeners = new Set<
    (snapshot: NotificationSnapshot, notice?: NotificationRecord) => void
  >();
  private rates = new Map<string, number[]>();
  constructor(readonly store: NotificationStore) {}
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
  private emit(snapshot: NotificationSnapshot, notice?: NotificationRecord) {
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
  ) {
    const input = notificationInputSchema.parse(raw);
    let notice!: NotificationRecord;
    let fresh = false;
    const snapshot = await this.store.transact((next) => {
      const existing =
        input.key &&
        next.items.find(
          (item) =>
            item.source === source &&
            item.projectId === projectId &&
            item.key === input.key,
        );
      if (existing) {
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
        read: false,
        pending: input.pending ?? false,
        level: input.level ?? "info",
      };
      next.items.push(notice);
      fresh = true;
    });
    this.emit(snapshot, fresh ? notice : undefined);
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
    this.emit(snapshot);
  }
  async mutate(operation: (next: NotificationSnapshot) => void) {
    this.emit(await this.store.transact(operation));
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
}
