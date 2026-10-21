import manifest from "../pal-manifest.json" with { type: "json" };
import { definePlugin } from "@pal/plugin-sdk";
import type { PluginCommandDeclaration } from "@pal/contracts";
import type {
  PluginContext,
  PluginDesktopWindow,
  PluginModule,
} from "@pal/plugin-sdk";
import { PetStore } from "./store.ts";
import { desktopHtml } from "./desktop-renderer.ts";
import type { AnimationState } from "./import.ts";

export const activate: PluginModule["activate"] = async (
  host: PluginContext,
) => {
  const store = new PetStore(host.storagePath);
  let petWindow: PluginDesktopWindow | undefined;
  let failure = "";
  let pending = Promise.resolve();
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = pending.then(() => {
      host.signal.throwIfAborted();
      return operation();
    });
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  };
  const snapshot = async () => ({
    pets: await store.list(),
    ...(await store.readSelection()),
    error: failure || undefined,
  });
  const hide = async () => {
    await petWindow?.close();
    petWindow = undefined;
    await store.select(null);
  };
  const show = async (id: string, requestSignal = host.signal) => {
    const signal = AbortSignal.any([host.signal, requestSignal]);
    signal.throwIfAborted();
    if (!host.desktopWindows)
      throw new Error(
        "当前宿主不支持桌面宠物，请更新 Modera 并授予桌面窗口权限。",
      );
    const pet = await store.get(id);
    await petWindow?.close();
    petWindow = undefined;
    const opened = await host.desktopWindows.open({
      id: "pet",
      title: pet.name,
      width: 192,
      height: 208,
      html: desktopHtml(),
    });
    petWindow = opened;
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    // Attach a rejection handler before update can fail or cancellation can fire.
    void ready.catch(() => {});
    const timeout = setTimeout(
      () => rejectReady(new Error("宠物图片加载超时。")),
      10000,
    );
    const abort = () => rejectReady(new Error("宠物插件已停用。"));
    signal.addEventListener("abort", abort, { once: true });
    const release = opened.onMessage((message) => {
      if (!message || typeof message !== "object" || !("type" in message))
        return;
      if (message.type === "ready") resolveReady();
      if (message.type === "error")
        rejectReady(new Error("宠物图片无法解码，请检查精灵图文件。"));
      if (message.type === "hide") void enqueue(hide).catch(() => {});
    });
    try {
      const dataUrl = (bytes: Buffer) =>
        `data:image/webp;base64,${bytes.toString("base64")}`;
      const animationSet =
        pet.version === 3
          ? Object.fromEntries(
              Object.entries(pet.animations ?? {}).map(([state, bytes]) => [
                state,
                {
                  animatedSrc: dataUrl(bytes),
                  stillSrc: pet.stills?.[state as AnimationState]
                    ? dataUrl(pet.stills[state as AnimationState]!)
                    : undefined,
                },
              ]),
            )
          : undefined;
      await opened.update({
        name: pet.name,
        version: pet.version,
        ...(pet.version === 3
          ? { animationSet }
          : {
              spritesheetDataUrl: `data:${pet.mimeType};base64,${pet.bytes.toString("base64")}`,
            }),
      });
      if (signal.aborted) abort();
      await ready;
      signal.throwIfAborted();
      await store.select(id);
      failure = "";
    } catch (error) {
      release();
      await opened.close();
      if (petWindow === opened) petWindow = undefined;
      await store.select(null);
      throw error;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
    }
  };
  const restoration = setTimeout(() => {
    void enqueue(async () => {
      const saved = await store.readSelection();
      if (saved.enabled && saved.selectedId) await show(saved.selectedId);
    }).catch((error) => {
      if (!host.signal.aborted)
        failure = "宠物恢复未完成，请在设置中重新显示。";
    });
  }, 0);
  host.signal.addEventListener(
    "abort",
    () => {
      clearTimeout(restoration);
      void petWindow?.close().catch(() => {});
      petWindow = undefined;
    },
    { once: true },
  );
  const registered = await definePlugin((pal) => {
    for (const definition of manifest.declarations.provides.commands) {
      pal.command.register({
        ...(definition as PluginCommandDeclaration),
        requiredPermissions: definition.requiredPermissions,
        inputSchema: definition.inputSchema,
        run: (raw, execution) =>
          enqueue(async () => {
            const signal = AbortSignal.any([
              host.signal,
              execution.context.signal,
            ]);
            signal.throwIfAborted();
            const action = definition.id.slice("pal.pets.".length);
            const input = raw as { id?: string; source?: string };
            try {
              if (action === "snapshot") return await snapshot();
              if (action === "show") {
                const selected = await store.readSelection();
                const id = selected.selectedId ?? (await store.list())[0]?.id;
                if (!id) throw new Error("请先在桌面宠物设置中导入一个宠物。");
                await show(id, signal);
              } else if (action === "import") {
                if (typeof input.source !== "string")
                  throw new Error("宠物操作需要文字参数。");
                if (
                  !host.grantedPermissions.has("pal.network.fetch") &&
                  /^https?:|^codex:/i.test(input.source)
                )
                  throw new Error("导入链接需要网络访问权限。");
                await store.import(input.source, { signal });
              } else if (action === "select") {
                if (typeof input.id !== "string")
                  throw new Error("宠物操作需要文字参数。");
                await show(input.id, signal);
              } else if (action === "hide") await hide();
              else if (action === "remove") {
                if (typeof input.id !== "string")
                  throw new Error("宠物操作需要文字参数。");
                const selected = await store.readSelection();
                if (selected.selectedId === input.id) await hide();
                signal.throwIfAborted();
                await store.remove(input.id);
              } else throw new Error("未知宠物操作。");
              failure = "";
              return await snapshot();
            } catch (cause) {
              failure = "宠物操作未完成，请检查资源后重试。";
              throw cause;
            }
          }),
      });
    }
  }).activate(host);
  return {
    ...registered,
    settings: {
      timeoutMs: 120000,
      commands: manifest.declarations.provides.commands.map((c) => c.id),
    },
  };
};
