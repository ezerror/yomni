import React, { useEffect, useState } from "react";
import { Menu, Tooltip, type MenuItem } from "@pal/ui";
import type { PluginFrontendApi } from "@pal/contracts";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { FileIcon } from "@phosphor-icons/react/dist/csr/File";
import { TerminalIcon } from "@phosphor-icons/react/dist/csr/Terminal";
import type { DefaultApp } from "./state/use-default-application";
import type { FileData } from "./state/file-tabs";

export type OpenAction =
  "default" | "application" | "terminal" | "folder" | "save-as";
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
}: {
  api: Pick<PluginFrontendApi, "commands">;
  file: FileData;
  active: boolean;
  busy: boolean;
  zh: boolean;
  canOpen: boolean;
  application?: DefaultApp;
  openers: { id: string; label: string }[];
  onAction(action: OpenAction, opener?: string): void;
}) {
  const [terminal, setTerminal] = useState(false);
  useEffect(() => {
    let alive = true;
    setTerminal(false);
    if (active)
      void api.commands
        .isAvailable("pal.terminal.open")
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
      disabled: busy || !!file.external,
      onSelect: () => onAction("save-as"),
    },
  ];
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
