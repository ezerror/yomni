import React, { useEffect, useRef, useState } from "react";
import type { PluginFrontendApi } from "@anypal/contracts";
import type { MenuItem } from "@anypal/ui";
import { FileIcon } from "@phosphor-icons/react/dist/csr/File";
import { AppWindowIcon } from "@phosphor-icons/react/dist/csr/AppWindow";
import { FolderOpenIcon } from "@phosphor-icons/react/dist/csr/FolderOpen";
import { TerminalWindowIcon } from "@phosphor-icons/react/dist/csr/TerminalWindow";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { ScissorsIcon } from "@phosphor-icons/react/dist/csr/Scissors";
import { CopyIcon } from "@phosphor-icons/react/dist/csr/Copy";
import { ClipboardIcon } from "@phosphor-icons/react/dist/csr/Clipboard";
import { PathIcon } from "@phosphor-icons/react/dist/csr/Path";
import { LinkIcon } from "@phosphor-icons/react/dist/csr/Link";
import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";

type Entry = { path: string; name: string; kind: "file" | "directory" };
type Application = { id: string; label: string; icon?: string };
type ContextResponse = {
  root: string;
  applications?: Application[];
  paths?: { absolute: string; relative: string };
};

export function useFileContextActions({
  api,
  entry,
  active,
  zh,
  canOpen,
  binding,
  search,
  refresh,
  paste,
  error,
}: {
  api: Pick<PluginFrontendApi, "command">;
  entry?: Entry;
  active: boolean;
  zh: boolean;
  canOpen: boolean;
  binding: number;
  search(path: string): void;
  refresh(): void;
  paste(
    path: string,
    target: string,
    move: boolean,
  ): Promise<boolean | undefined>;
  error(error: unknown): void;
}): { items: MenuItem[]; addToChat: MenuItem; cutPath?: string } {
  const [applications, setApplications] = useState<{
    path: string;
    items: Application[];
  }>();
  const [terminal, setTerminal] = useState(false);
  const [clipboard, setClipboard] = useState<{
    entry: Entry;
    root: string;
    move: boolean;
  }>();
  const generation = useRef(0);
  useEffect(() => {
    generation.current++;
    setClipboard(undefined);
  }, [binding]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    void api.command
      .isAvailable("pal.terminal.open")
      .then((value) => {
        if (alive) setTerminal(value);
      })
      .catch(() => {});
    if (entry?.kind === "file" && canOpen) {
      void api.command
        .execute<ContextResponse>("pal.file-manager.context-action", {
          path: entry.path,
          action: "applications",
        })
        .then((value) => {
          if (alive)
            setApplications({
              path: entry.path,
              items: value.applications ?? [],
            });
        })
        .catch((cause) =>
          console.warn("[file-manager] Open with query failed", cause),
        );
    }
    return () => {
      alive = false;
    };
  }, [active, entry?.path, entry?.kind, canOpen, api]);

  useEffect(() => {
    if (!clipboard?.move) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") setClipboard(undefined);
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [clipboard?.move]);

  const path = entry?.path ?? "";
  const directory =
    entry?.kind === "directory" ? path : path.replace(/(^|\/)[^/]*$/, "");
  const call = (
    action: string,
    extra: Record<string, unknown> = {},
    target = path,
  ) =>
    api.command.execute<ContextResponse>("pal.file-manager.context-action", {
      path: target,
      action,
      ...extra,
    });
  const perform = (action: () => Promise<unknown>) => () => {
    void action().catch(error);
  };
  const items: MenuItem[] = [];
  if (entry?.kind === "file" && canOpen) {
    const apps = applications?.path === path ? applications.items : [];
    items.push({
      label: zh ? "打开方式" : "Open with",
      icon: AppWindowIcon,
      submenuWidth: 220,
      children: [
        {
          label: zh ? "默认应用" : "Default app",
          icon: AppWindowIcon,
          onSelect: perform(() =>
            api.command.execute("pal.file-manager.open", {
              path,
              opener: "default",
            }),
          ),
        },
        ...apps.map((app): MenuItem => ({
          label: app.label,
          icon: app.icon
            ? () => (
                <img
                  src={app.icon}
                  alt=""
                  width={16}
                  height={16}
                  style={{ objectFit: "contain", flexShrink: 0 }}
                />
              )
            : FileIcon,
          onSelect: perform(() => call("open-with", { application: app.id })),
        })),
        {
          label: zh ? "选择其他应用…" : "Choose another app…",
          icon: DotsThreeIcon,
          separatorBefore: true,
          onSelect: perform(() => call("choose-app")),
        },
      ],
    });
  }
  if (canOpen)
    items.push({
      label: zh ? "在文件资源管理器中显示" : "Show in file explorer",
      icon: FolderOpenIcon,
      onSelect: perform(() => call("reveal")),
    });
  items.push(
    {
      label: zh ? "在集成终端中打开" : "Open in integrated terminal",
      icon: TerminalWindowIcon,
      disabled: !terminal,
      onSelect: perform(() => call("terminal")),
    },
    {
      label: zh ? "在文件夹中查找…" : "Find in folder…",
      icon: MagnifyingGlassIcon,
      separatorBefore: true,
      onSelect: () => search(directory),
    },
  );
  for (const move of [true, false])
    items.push({
      label: move ? (zh ? "剪切" : "Cut") : zh ? "复制" : "Copy",
      icon: move ? ScissorsIcon : CopyIcon,
      separatorBefore: move,
      disabled: !entry,
      onSelect: perform(async () => {
        if (!entry) return;
        const version = generation.current;
        const result = await call("paths");
        if (version === generation.current)
          setClipboard({ entry, root: result.root, move });
      }),
    });
  items.push({
    label: zh ? "粘贴" : "Paste",
    icon: ClipboardIcon,
    disabled: !clipboard,
    onSelect: perform(async () => {
      if (!clipboard) return;
      const version = generation.current;
      const current = await call("paths");
      if (version !== generation.current) return;
      if (current.root !== clipboard.root)
        throw new Error(
          zh
            ? "请在同一项目目录中粘贴"
            : "Paste within the same project directory",
        );
      const target = [directory, clipboard.entry.name]
        .filter(Boolean)
        .join("/");
      if (!(await paste(clipboard.entry.path, target, clipboard.move)))
        throw new Error(zh ? "粘贴未完成" : "Paste did not complete");
      if (version === generation.current) {
        if (clipboard.move) setClipboard(undefined);
        refresh();
      }
    }),
  });
  for (const relative of [false, true])
    items.push({
      label: relative
        ? zh
          ? "复制相对路径"
          : "Copy relative path"
        : zh
          ? "复制路径"
          : "Copy path",
      separatorBefore: !relative,
      icon: relative ? LinkIcon : PathIcon,
      onSelect: perform(async () => {
        const result = await call("paths");
        if (result.paths)
          await navigator.clipboard.writeText(
            relative ? result.paths.relative : result.paths.absolute,
          );
      }),
    });
  return {
    items,
    addToChat: {
      label: zh ? "添加到聊天" : "Add to chat",
      icon: ChatCircleIcon,
      separatorBefore: true,
      disabled: entry?.kind !== "file",
      onSelect: perform(() => call("chat")),
    },
    cutPath: clipboard?.move ? clipboard.entry.path : undefined,
  };
}
