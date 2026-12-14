import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { PluginUiRenderer } from "@yomni/plugin-sdk";
import type {
  DesktopPluginCapabilities,
  PluginDesktopWindow,
} from "@yomni/plugin-sdk/desktop";

type Item = { id: string; text: string; done: boolean };
type Owner = PluginContext & Pick<DesktopPluginCapabilities, "desktopWindows">;
const apps = [
  { kind: "clips", title: "Clippings", zh: "摘录簿", icon: "file" },
  { kind: "checklist", title: "Checklist", zh: "核对清单", icon: "box" },
] as const;

// Both presentations run the same local React bundle. User content only travels as data.
async function windowDocument() {
  const [css, js] = await Promise.all(
    ["quick.css", "quick.js"].map((file) =>
      readFile(join(__dirname, "ui", file), "utf8"),
    ),
  );
  return (
    '<meta charset="utf-8"><style>' +
    css +
    '</style><div id="root"></div><script>' +
    js.replace(/<\/script/gi, "<\\/script") +
    "</script>"
  );
}

export function quickPanels(host: Owner): PluginUiRenderer[] {
  const windows = new Map<string, PluginDesktopWindow>();
  let pending = Promise.resolve();
  const enqueue = (operation: () => Promise<void>) => {
    const task = pending.then(() => {
      host.signal.throwIfAborted();
      return operation();
    });
    pending = task.catch(() => {});
    return task;
  };
  host.signal.addEventListener("abort", () => windows.clear(), { once: true });
  const read = async (key: string): Promise<Item[]> => {
    try {
      return JSON.parse(
        await readFile(join(host.storagePath, key + ".json"), "utf8"),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  };
  const send = async (key: string, data: unknown) => {
    const win = windows.get(key);
    if (win)
      try {
        await win.update(data);
      } catch {
        if (windows.get(key) === win) windows.delete(key);
      }
  };
  const mutate = async (key: string, action: string, value: string) => {
    const items = await read(key);
    if (action === "add" && value.trim())
      items.unshift({ id: randomUUID(), text: value.trim(), done: false });
    else if (action === "toggle") {
      const item = items.find((row) => row.id === value);
      if (!item) throw Error("Item unavailable");
      item.done = !item.done;
    } else throw Error("Invalid action");
    const file = join(host.storagePath, key + ".json");
    await writeFile(file + ".tmp", JSON.stringify(items));
    await rename(file + ".tmp", file);
    await send(key, { items });
    host.invalidateUi?.();
  };
  return apps.map(({ kind, title, zh, icon }): PluginUiRenderer => {
    const keyFor = (projectId?: string) =>
      kind +
      "-" +
      createHash("sha256")
        .update(projectId || "independent")
        .digest("hex");
    return {
      id: "yomni.project-actions." + kind,
      // Storage belongs to the project. Draft edits are bound to the opening conversation.
      scope: "conversation",
      restoreVersion: 1,
      frontend: "quick",
      launcher: { title, icon, locales: { "zh-CN": { title: zh } } },
      requiredPermissions: [
        "yomni.storage.read",
        "yomni.storage.write",
        "yomni.desktop.windows",
      ],
      actions: ["add", "toggle", "popout", "appearance", "stage"],
      readOnlyActions: ["appearance"],
      async render(request, context) {
        const key = keyFor(context.projectId);
        return {
          title: request.locale.startsWith("zh") ? zh : title,
          children: [],
          data: {
            kind,
            items: await read(key),
            windowAvailable: !!host.desktopWindows,
          },
        };
      },
      async act({ id, value }, context, request) {
        const key = keyFor(context.projectId);
        const stage = async (itemId: string) => {
          const item = (await read(key)).find((item) => item.id === itemId);
          const service = host.services?.draftEdits;
          if (!item || !service)
            throw Error("Reopen the conversation to add this item");
          const result = (await service.call(
            "apply",
            { text: item.text },
            {
              ...(context.projectId ? { projectId: context.projectId } : {}),
              ...(context.sessionId ? { sessionId: context.sessionId } : {}),
              signal: host.signal,
            },
          )) as { status: string };
          if (result.status !== "staged") throw Error("Draft unavailable");
        };
        if (id === "stage") return stage(value ?? "");
        if (id === "appearance" || id === "popout") {
          const theme = JSON.parse(value || "null");
          const locale = request.locale;
          if (id === "appearance") return send(key, { theme, locale });
          if (!host.desktopWindows) throw Error("Window unavailable");
          return enqueue(async () => {
            const win = await host.desktopWindows!.open({
              id: createHash("sha256").update(key).digest("hex"),
              title: locale.startsWith("zh") ? zh : title,
              width: 392,
              height: 490,
              presentation: "app",
              html: await windowDocument(),
            });
            windows.set(key, win);
            const sync = async () =>
              send(key, { kind, items: await read(key), locale, theme });
            win.onMessage((message) => {
              if (
                windows.get(key) !== win ||
                !message ||
                typeof message !== "object"
              )
                return;
              const { action, value } = message as Record<string, unknown>;
              if (action === "ready") {
                void sync().catch(() => send(key, { error: true }));
                return;
              }
              if (
                (action === "add" ||
                  action === "toggle" ||
                  action === "stage") &&
                typeof value === "string"
              )
                void enqueue(() =>
                  action === "stage"
                    ? stage(value)
                    : mutate(key, action, value),
                ).then(
                  () => send(key, { saved: true }),
                  () => send(key, { error: true }),
                );
            });
            await sync();
          });
        }
        return enqueue(() => mutate(key, id, value ?? ""));
      },
    };
  });
}
