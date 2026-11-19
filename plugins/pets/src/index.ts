import type { PluginContext } from "@yomni/contracts/plugin";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import manifest from "../yomni-manifest.json" with { type: "json" };
import { definePlugin, yomni } from "@yomni/plugin-sdk";
import type { PluginCommandDeclaration } from "@yomni/contracts";
import type { PluginDesktopWindow } from "@yomni/plugin-sdk/desktop";
import { PetStore } from "./store.ts";
import { desktopHtml } from "./desktop-renderer.ts";
import type { AnimationState } from "./import.ts";
import path from "node:path";
import { PetRunObserver } from "./run-activity.ts";

type DomainPluginContext = PluginContext & DesktopPluginCapabilities;

const plugin = definePlugin<DomainPluginContext>(
  async ({ context: desktop }) => {
    const store = new PetStore(yomni.storagePath);
    let petWindow: PluginDesktopWindow | undefined;
    let failure = "";
    const activity = new PetRunObserver(desktop, (next) => {
      void petWindow?.update({ activity: next }).catch(() => {});
    });
    const builtinReady = store
      .ensureBuiltin(
        path.resolve(__dirname, "../builtin/xiaoju.yomnipet"),
        "小橘",
        ["Yomni · MiniMax H3 追视动作包"],
      )
      .then(() =>
        store.ensureBuiltin(
          path.resolve(__dirname, "../builtin/blackbird.yomnipet"),
          "Yomni Bird",
        ),
      )
      .catch(() => {
        failure = "内置宠物安装失败，请重新安装宠物插件。";
      });
    let pending = Promise.resolve();
    const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
      const result = pending.then(() => {
        yomni.signal.throwIfAborted();
        return operation();
      });
      pending = result.then(
        () => {},
        () => {},
      );
      return result;
    };
    const snapshot = async () => {
      await builtinReady;
      return {
        pets: await store.list(),
        ...(await store.readSelection()),
        error: failure || undefined,
      };
    };
    const hide = async () => {
      await petWindow?.close();
      petWindow = undefined;
      await store.setEnabled(false);
    };
    const show = async (id: string, requestSignal = yomni.signal) => {
      const signal = AbortSignal.any([yomni.signal, requestSignal]);
      signal.throwIfAborted();
      if (!desktop.desktopWindows)
        throw new Error(
          "当前宿主不支持桌面宠物，请更新 Yomni 并授予桌面窗口权限。",
        );
      const pet = await store.get(id);
      await petWindow?.close();
      petWindow = undefined;
      const opened = await desktop.desktopWindows.open({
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
          activity: activity.state,
          name: pet.name,
          version: pet.version,
          ...(pet.version === 3
            ? {
                animationSet,
                lookFrameSet: pet.lookFrames?.map(dataUrl),
                lookStillFrameSet: pet.lookStills?.map(dataUrl),
                lookReturnFrameSet: pet.lookReturns?.map(dataUrl),
                tracking: pet.tracking,
              }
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
        await store.setEnabled(false);
        throw error;
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
      }
    };
    void enqueue(async () => {
      await builtinReady;
      const saved = await store.readSelection();
      if (saved.enabled && saved.selectedId) await show(saved.selectedId);
    }).catch((error) => {
      if (!yomni.signal.aborted)
        failure = "宠物恢复未完成，请在设置中重新显示。";
    });
    yomni.signal.addEventListener(
      "abort",
      () => {
        void petWindow?.close().catch(() => {});
        petWindow = undefined;
      },
      { once: true },
    );
    for (const definition of manifest.declarations.provides.commands) {
      yomni.command.register({
        ...(definition as PluginCommandDeclaration),
        ...(definition.id === "yomni.pets.show"
          ? {
              resolveAccountMenu: () =>
                petWindow
                  ? {
                      title: "Hide pet",
                      locales: { "zh-CN": { title: "隐藏宠物" } },
                    }
                  : definition.accountMenu!,
            }
          : {}),
        requiredPermissions: definition.requiredPermissions,
        inputSchema: definition.inputSchema,
        run: (raw, execution) =>
          enqueue(async () => {
            await builtinReady;
            const signal = AbortSignal.any([
              yomni.signal,
              execution.context.signal,
            ]);
            signal.throwIfAborted();
            const action = definition.id.slice("yomni.pets.".length);
            const input = raw as {
              id?: string;
              source?: string;
              offset?: number;
              animated?: boolean;
            };
            try {
              if (action === "snapshot") return await snapshot();
              if (action === "preview") {
                if (typeof input.id !== "string")
                  throw new Error("宠物操作需要文字参数。");
                return await store.preview(
                  input.id,
                  input.offset,
                  input.animated,
                );
              }
              if (action === "show") {
                const selected = await store.readSelection();
                if (petWindow) await hide();
                else {
                  const id = selected.selectedId ?? (await store.list())[0]?.id;
                  if (!id)
                    throw new Error("请先在桌面宠物设置中导入一个宠物。");
                  await show(id, signal);
                }
              } else if (action === "import") {
                if (typeof input.source !== "string")
                  throw new Error("宠物操作需要文字参数。");
                if (
                  !yomni.grantedPermissions.has("yomni.network.fetch") &&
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
    return {
      settings: {
        timeoutMs: 120000,
        commands: manifest.declarations.provides.commands.map((c) => c.id),
      },
    };
  },
);
export const activate = plugin.activate;
