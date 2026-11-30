import { z } from "zod";
import type { PluginUiRenderer } from "@yomni/contracts";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { NotificationsOwner } from "./owner";
import { snoozePresets } from "../shared/inbox-state";

const actionInput = z
  .object({
    id: z.string().uuid(),
    version: z.number().int().positive(),
    value: z.union([z.boolean(), z.string().max(40000), z.null()]).optional(),
  })
  .strict();

export function inboxUi(
  owner: NotificationsOwner,
  host: PluginContext,
): PluginUiRenderer {
  return {
    id: "yomni.notifications.inbox",
    hostRenderer: "inbox",
    workbench: {
      title: "Inbox",
      icon: "inbox",
      order: -200,
      locales: { "zh-CN": { title: "收件箱" } },
    },
    requiredPermissions: [
      "yomni.notifications.read",
      "yomni.notifications.manage",
    ],
    actions: ["refresh", "read", "readAll", "respond", "snooze", "resume"],
    actionLimits: { maxValueChars: 50000, timeoutMs: 30000 },
    viewLimits: { maxChars: 6000000, maxValues: 100000 },
    async act(action, context) {
      if (action.id === "refresh") return owner.requests.recheck();
      if (action.id === "readAll") return owner.readAll();
      const value = actionInput.parse(JSON.parse(action.value ?? "{}"));
      if (action.id === "snooze" || action.id === "resume")
        return owner.service.setSnooze(
          value.id,
          value.version,
          action.id === "snooze"
            ? z.enum(snoozePresets).parse(value.value)
            : undefined,
        );
      const item = owner.service
        .snapshot()
        .items.find((item) => item.id === value.id);
      if (!item || (item.version ?? 1) !== value.version)
        throw new Error("This item changed. Refresh the Inbox and try again.");
      if (action.id === "read")
        return void (await owner.change(value.id, "read"));
      if (action.id === "respond" && value.value !== undefined)
        await owner.requests.respond(
          value.id,
          value.version,
          value.value,
          context.signal,
        );
    },
    async render(request) {
      const snapshot = owner.service.snapshot();
      const projects = (await host.services?.projects
        ?.call("list", {}, { signal: host.signal })
        .catch(() => undefined)) as
        | { items: { id: string; name: string }[] }
        | undefined;
      const labels = new Map(
        projects?.items.map((project) => [project.id, project.name]),
      );
      const sources = new Map(
        host
          .catalog!.list()
          .map((entry) => [entry.manifest.id, entry.manifest]),
      );
      for (const item of snapshot.items) {
        item.projectLabel =
          (item.projectId ? labels.get(item.projectId) : undefined) ??
          item.projectLabel;
        const source = sources.get(item.source);
        const locale =
          source?.locales?.[request.locale] ??
          (request.locale.startsWith("zh")
            ? (source?.locales?.["zh-CN"] ?? source?.locales?.zh)
            : undefined);
        item.sourceLabel = locale?.name ?? item.sourceLabel;
      }
      return {
        title: request.locale.startsWith("zh") ? "收件箱" : "Inbox",
        children: [],
        data: { inbox: snapshot },
      };
    },
  };
}
