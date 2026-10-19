import {
  MenuAction,
  MenuPanel,
  MenuItems,
  type MenuItem,
  PopoverMorph,
} from "@pal/ui";
import { FolderIcon as Folder } from "@phosphor-icons/react/dist/csr/Folder";
import { PencilIcon as Pencil } from "@phosphor-icons/react/dist/csr/Pencil";
import { PlusIcon as Plus } from "@phosphor-icons/react/dist/csr/Plus";
import { TrashIcon as Trash2 } from "@phosphor-icons/react/dist/csr/Trash";
import React, { useState } from "react";

function EmptyMenuIcon() {
  return (
    <svg width={16} height={16} aria-hidden="true" style={{ flexShrink: 0 }} />
  );
}

function reserveIconColumn(items: readonly MenuItem[]): MenuItem[] {
  return items.map((item) => ({
    ...item,
    icon: item.icon ?? EmptyMenuIcon,
    ...(item.children ? { children: reserveIconColumn(item.children) } : {}),
  }));
}

export function FileActionsMenu({
  anchor,
  zh,
  hasEntry,
  onClose,
  onCreate,
  onRename,
  onDelete,
  extensions = [],
  actions = [],
  trailingActions = [],
}: {
  anchor: HTMLElement | { x: number; y: number };
  zh: boolean;
  hasEntry: boolean;
  onClose(): void;
  onCreate(kind: "file" | "directory"): void;
  onRename(): void;
  onDelete(): void;
  actions?: readonly MenuItem[];
  trailingActions?: readonly MenuItem[];
  extensions?: readonly {
    id: string;
    title: string;
    owner: string;
    execute(): void | Promise<void>;
  }[];
}) {
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const filtered = extensions.filter((item) =>
    `${item.title} ${item.owner}`.toLowerCase().includes(query.toLowerCase()),
  );
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(filtered.length / 50) - 1),
  );
  const visible = more
    ? filtered.slice(currentPage * 50, (currentPage + 1) * 50)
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
      className={`file-context-menu mu-menu-popover mu-menu-${anchor instanceof HTMLElement ? "dropdown" : "context"}`}
    >
      <div>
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
          <div className="mu-menu-separator" role="separator" />
          <MenuItems items={reserveIconColumn(actions)} close={onClose} />
          {hasEntry && (
            <>
              <div className="mu-menu-separator" role="separator" />
              <MenuAction
                icon={<Pencil size={16} />}
                onSelect={select(onRename)}
              >
                {zh ? "重命名" : "Rename"}
              </MenuAction>
              <MenuAction
                icon={<Trash2 size={16} />}
                onSelect={select(onDelete)}
              >
                {zh ? "删除" : "Delete"}
              </MenuAction>
            </>
          )}
          {!!extensions.length && (
            <>
              <div className="mu-menu-separator" role="separator" />
              {more && (
                <input
                  aria-label={zh ? "搜索插件操作" : "Search plugin actions"}
                  placeholder={zh ? "搜索插件操作" : "Search plugin actions"}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setPage(0);
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                />
              )}
              <div
                className="file-plugin-actions"
                style={{ maxHeight: 180, overflowY: "auto" }}
              >
                {visible.map((item) => (
                  <MenuAction
                    icon={<EmptyMenuIcon />}
                    key={item.id}
                    disabled={busy}
                    onSelect={async () => {
                      if (busy) return;
                      setBusy(true);
                      try {
                        await item.execute();
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <span>
                      {item.title}
                      <small style={{ display: "block", opacity: 0.65 }}>
                        {item.owner}
                      </small>
                    </span>
                  </MenuAction>
                ))}
              </div>
              {more && filtered.length > 50 && (
                <div
                  className="file-plugin-pagination"
                  style={{ display: "flex", alignItems: "center", gap: 4 }}
                >
                  <MenuAction
                    icon={<EmptyMenuIcon />}
                    disabled={currentPage === 0}
                    onSelect={() => setPage(currentPage - 1)}
                  >
                    {zh ? "上一页" : "Previous page"}
                  </MenuAction>
                  <small>
                    {currentPage + 1} / {Math.ceil(filtered.length / 50)}
                  </small>
                  <MenuAction
                    icon={<EmptyMenuIcon />}
                    disabled={(currentPage + 1) * 50 >= filtered.length}
                    onSelect={() => setPage(currentPage + 1)}
                  >
                    {zh ? "下一页" : "Next page"}
                  </MenuAction>
                </div>
              )}
              {extensions.length > 3 && (
                <MenuAction
                  icon={<EmptyMenuIcon />}
                  onSelect={() => setMore(!more)}
                >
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
          <MenuItems
            items={reserveIconColumn(trailingActions)}
            close={onClose}
          />
        </MenuPanel>
      </div>
    </PopoverMorph>
  );
}
