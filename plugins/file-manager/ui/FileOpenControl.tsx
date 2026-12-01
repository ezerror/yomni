import React, { useEffect, useState } from "react";
import { Menu, Tooltip, type MenuItem } from "@yomni/ui";
import type { PluginFrontendApi } from "@yomni/contracts";
import {
  ChevronDown as CaretDownIcon,
  Ellipsis as MoreIcon,
  File as FileIcon,
  Terminal as TerminalIcon,
} from "@yomni/ui/icons";
import type { DefaultApp } from "./state/use-default-application";
import type { FileData } from "./state/file-tabs";

export type OpenAction =
  | "default"
  | "application"
  | "terminal"
  | "folder"
  | "save-as";
export function FileOpenControl({
  api,
  file,
  active,
  busy,
  zh,
  canOpen,
  application,
  openers,
  onAction,
  overflowItems,
}: {
  api: Pick<PluginFrontendApi, "command">;
  file: FileData;
  active: boolean;
  busy: boolean;
  zh: boolean;
  canOpen: boolean;
  application?: DefaultApp;
  openers: { id: string; label: string }[];
  onAction(action: OpenAction, opener?: string): void;
  overflowItems?: readonly MenuItem[] | undefined;
}) {
  const [terminal, setTerminal] = useState(false);
  useEffect(() => {
    let alive = true;
    setTerminal(false);
    if (active)
      void api.command
        .isAvailable("yomni.terminal.open")
        .then((available) => {
          if (alive) setTerminal(available);
        })
        .catch(() => {});
    return () => {
      alive = false;
    };
  }, [api, active]);
  const appName = application?.name || (zh ? "默认应用" : "Default app");
  const AppIcon = () =>
    application?.icon ? (
      <img src={application.icon} width={16} height={16} alt="" />
    ) : (
      <FileIcon />
    );
  const items: MenuItem[] = [
    ...(canOpen
      ? [
          {
            label: appName,
            icon: AppIcon,
            disabled: busy,
            onSelect: () => onAction("default"),
          },
        ]
      : []),
    ...openers.map((opener) => ({
      label: opener.label,
      disabled: busy,
      onSelect: () => onAction("application", opener.id),
    })),
    {
      label: zh ? "终端" : "Terminal",
      icon: TerminalIcon,
      disabled: busy || !terminal,
      onSelect: () => onAction("terminal"),
    },
    ...(canOpen
      ? [
          {
            label: zh ? "打开所在文件夹" : "Show in folder",
            separatorBefore: true,
            disabled: busy,
            onSelect: () => onAction("folder"),
          },
        ]
      : []),
    {
      label: zh ? "另存为…" : "Save as…",
      separatorBefore: !canOpen,
      disabled: busy,
      onSelect: () => onAction("save-as"),
    },
  ];
  if (overflowItems) {
    return (
      <Menu
        label={zh ? "更多文件操作" : "More file actions"}
        triggerContent={<MoreIcon />}
        popupAlign="end"
        size="compact"
        items={[
          ...overflowItems,
          ...items.map((item, index) =>
            index === 0 && overflowItems.length
              ? { ...item, separatorBefore: true }
              : item,
          ),
        ]}
      />
    );
  }
  return (
    <div className="file-open-control">
      <Tooltip content={zh ? `在 ${appName} 中打开` : `Open in ${appName}`}>
        <button
          className="file-open-default"
          disabled={busy || !canOpen}
          onClick={() => onAction("default")}
        >
          <AppIcon />
          {zh ? "打开" : "Open"}
        </button>
      </Tooltip>
      <Menu
        label={zh ? "打开方式" : "Open with"}
        triggerContent={<CaretDownIcon />}
        popupAlign="end"
        items={items}
      />
    </div>
  );
}
