import { MenuAction, MenuPanel, PopoverMorph } from "@modera/ui";
import { FolderIcon as Folder } from "@phosphor-icons/react/dist/csr/Folder";
import { PencilIcon as Pencil } from "@phosphor-icons/react/dist/csr/Pencil";
import { PlusIcon as Plus } from "@phosphor-icons/react/dist/csr/Plus";
import { ArrowsClockwiseIcon as RefreshCw } from "@phosphor-icons/react/dist/csr/ArrowsClockwise";
import { TrashIcon as Trash2 } from "@phosphor-icons/react/dist/csr/Trash";
import React, { useState } from "react";

export function FileActionsMenu({
  anchor,
  zh,
  hasEntry,
  onClose,
  onCreate,
  onRename,
  onDelete,
  onRefresh,
  extensions = [],
}: {
  anchor: HTMLElement | { x: number; y: number };
  zh: boolean;
  hasEntry: boolean;
  onClose(): void;
  onCreate(kind: "file" | "directory"): void;
  onRename(): void;
  onDelete(): void;
  onRefresh(): void;
  extensions?: readonly {
    id: string;
    title: string;
    owner: string;
    execute(): void;
  }[];
}) {
  const [more, setMore] = useState(false);
  const [query, setQuery] = useState("");
  const visible = more
    ? extensions.filter((item) =>
        `${item.title} ${item.owner}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      )
    : extensions.slice(0, 3);
  const select = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <PopoverMorph
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      anchor={anchor}
      className={`mu-menu-popover mu-menu-${anchor instanceof HTMLElement ? "dropdown" : "context"}`}
    >
      <MenuPanel label={zh ? "文件操作" : "File actions"}>
        <MenuAction
          icon={<Plus size={16} />}
          onSelect={select(() => onCreate("file"))}
        >
          {zh ? "新建文件" : "New file"}
        </MenuAction>
        <MenuAction
          icon={<Folder size={16} />}
          onSelect={select(() => onCreate("directory"))}
        >
          {zh ? "新建文件夹" : "New folder"}
        </MenuAction>
        {hasEntry && (
          <>
            <div className="mu-menu-separator" role="separator" />
            <MenuAction icon={<Pencil size={16} />} onSelect={select(onRename)}>
              {zh ? "重命名" : "Rename"}
            </MenuAction>
            <MenuAction
              icon={<Trash2 size={16} />}
              danger
              onSelect={select(onDelete)}
            >
              {zh ? "删除" : "Delete"}
            </MenuAction>
          </>
        )}
        <div className="mu-menu-separator" role="separator" />
        <MenuAction icon={<RefreshCw size={16} />} onSelect={select(onRefresh)}>
          {zh ? "刷新" : "Refresh"}
        </MenuAction>
        {!!extensions.length && (
          <>
            <div className="mu-menu-separator" role="separator" />
            {more && (
              <input
                aria-label={zh ? "搜索插件操作" : "Search plugin actions"}
                placeholder={zh ? "搜索插件操作" : "Search plugin actions"}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => event.stopPropagation()}
              />
            )}
            <div className="file-plugin-actions">
              {visible.map((item) => (
                <MenuAction key={item.id} onSelect={select(item.execute)}>
                  <span>
                    {item.title}
                    <small style={{ display: "block", opacity: 0.65 }}>
                      {item.owner}
                    </small>
                  </span>
                </MenuAction>
              ))}
            </div>
            {extensions.length > 3 && (
              <MenuAction onSelect={() => setMore(!more)}>
                {more
                  ? zh
                    ? "收起"
                    : "Show fewer"
                  : zh
                    ? `更多插件操作（${extensions.length}）`
                    : `More plugin actions (${extensions.length})`}
              </MenuAction>
            )}
          </>
        )}
      </MenuPanel>
    </PopoverMorph>
  );
}
