import React, { useEffect, useMemo, useRef, useState } from "react";
import type { PluginFrontendApi } from "@yomni/contracts";
import { PopoverMorph } from "@yomni/ui";
import { FileTreeView } from "@yomni/ui/files";
type Entry = { name: string; path: string; kind: "file" | "directory" };
type Props = {
  api: Pick<PluginFrontendApi, "command">;
  active: boolean;
  rootName: string;
  path?: string;
  external?: boolean;
  theme?: "light" | "dark";
  zh: boolean;
  onSelect(entry: Entry): unknown;
};
function DirectoryPicker({
  api,
  active,
  initial,
  theme,
  zh,
  onSelect,
  close,
}: Pick<Props, "api" | "active" | "theme" | "zh" | "onSelect"> & {
  initial: string;
  close(): void;
}) {
  const [directories, setDirectories] = useState<Record<string, Entry[]>>({});
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const loaded = useRef(new Set<string>());
  const pending = useRef(new Set<string>());
  const load = async (directory: string) => {
    if (
      !active ||
      loaded.current.has(directory) ||
      pending.current.has(directory)
    )
      return;
    const epoch = generation.current;
    pending.current.add(directory);
    setFailed(false);
    try {
      const result = await api.command.execute<{
        result?: { entries?: Entry[] };
      }>("yomni.file-manager.list", { path: directory });
      if (epoch !== generation.current) return;
      loaded.current.add(directory);
      setDirectories((previous) => ({
        ...previous,
        [directory]: result?.result?.entries ?? [],
      }));
    } catch {
      if (epoch === generation.current) setFailed(true);
    } finally {
      if (epoch === generation.current) pending.current.delete(directory);
    }
  };
  useEffect(() => {
    ++generation.current;
    loaded.current.clear();
    pending.current.clear();
    setDirectories({});
    void load(initial);
    return () => {
      ++generation.current;
    };
  }, [api, active, initial]);
  const entries = useMemo(
    () => Object.values(directories).flat(),
    [directories],
  );
  const prefix = initial ? initial + "/" : "";
  const visible = useMemo(
    () =>
      entries.map((entry) => ({
        ...entry,
        path: entry.path.slice(prefix.length),
      })),
    [entries, prefix],
  );
  return (
    <div
      className="breadcrumb-picker"
      style={{
        width: "min(360px, calc(100vw - 40px))",
        height: 320,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        padding: 4,
      }}
    >
      {failed && (
        <span role="alert">
          {zh ? "无法读取目录" : "Unable to load folder"}
        </span>
      )}
      {!directories[initial] ? (
        !failed && <span>{zh ? "加载中…" : "Loading…"}</span>
      ) : entries.length === 0 ? (
        <span>{zh ? "空文件夹" : "Empty folder"}</span>
      ) : (
        <FileTreeView
          entries={visible}
          theme={theme}
          label={zh ? "文件" : "Files"}
          initiallyOpen={false}
          canMutate={false}
          onExpand={(path) => {
            void load(prefix + path);
          }}
          onOpen={(path) => {
            const entry = entries.find((item) => item.path === prefix + path);
            if (entry?.kind === "file") {
              close();
              void onSelect(entry);
            }
          }}
        />
      )}
    </div>
  );
}
function BreadcrumbPopup({
  label,
  current,
  children,
}: {
  label: string;
  current: boolean;
  children(close: () => void): React.ReactNode;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className={current ? "breadcrumb-current" : undefined}>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
      </button>
      <PopoverMorph
        open={open}
        onOpenChange={setOpen}
        anchor={anchor.current}
        align="start"
        className="breadcrumb-popover yomni-menu-popover yomni-menu-dropdown"
      >
        {open && (
          <div role="dialog" aria-label={label}>
            {children(() => setOpen(false))}
          </div>
        )}
      </PopoverMorph>
    </div>
  );
}
export function FileBreadcrumbs({
  api,
  active,
  rootName,
  theme,
  path,
  external,
  zh,
  onSelect,
}: Props) {
  const trail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (trail.current) trail.current.scrollLeft = trail.current.scrollWidth;
  }, [path]);
  const parts = external
    ? [path?.split(/[\\/]/).at(-1) ?? rootName]
    : [rootName, ...(path?.split("/").filter(Boolean) ?? [])];
  return (
    <div
      ref={trail}
      className="file-breadcrumbs"
      aria-label={zh ? "文件路径" : "File path"}
    >
      {parts.map((label, index) => (
        <React.Fragment key={`${index}:${label}`}>
          {index > 0 && (
            <span className="breadcrumb-separator" aria-hidden="true">
              ›
            </span>
          )}
          {external ? (
            <strong>{label}</strong>
          ) : (
            <BreadcrumbPopup current={index === parts.length - 1} label={label}>
              {(close) => (
                <DirectoryPicker
                  theme={theme}
                  api={api}
                  active={active}
                  initial={parts
                    .slice(
                      1,
                      index === parts.length - 1 && path ? index : index + 1,
                    )
                    .join("/")}
                  zh={zh}
                  close={close}
                  onSelect={onSelect}
                />
              )}
            </BreadcrumbPopup>
          )}
        </React.Fragment>
      ))}
    </div>
  );
}
