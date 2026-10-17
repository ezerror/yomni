import React, { useEffect, useRef, useState } from "react";
import type { PluginFrontendApi } from "@pal/contracts";
import { Menu } from "@pal/ui";
import { PierreFileIcon } from "@pal/ui/files";
type Entry = { name: string; path: string; kind: "file" | "directory" };
type Props = {
  api: Pick<PluginFrontendApi, "commands">;
  active: boolean;
  rootName: string;
  path?: string;
  external?: boolean;
  zh: boolean;
  onSelect(entry: Entry): unknown;
};
function DirectoryPicker({
  api,
  active,
  initial,
  zh,
  onSelect,
  close,
}: Pick<Props, "api" | "active" | "zh" | "onSelect"> & {
  initial: string;
  close(): void;
}) {
  const [directory, setDirectory] = useState(initial);
  const [entries, setEntries] = useState<Entry[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setEntries(undefined);
    setFailed(false);
    if (active)
      void api.commands
        .execute<{ result?: { entries?: Entry[] } }>("pal.file-manager.list", {
          path: directory,
        })
        .then(
          (result) => {
            if (current) setEntries(result?.result?.entries ?? []);
          },
          () => {
            if (current) setFailed(true);
          },
        );
    return () => {
      current = false;
    };
  }, [api, active, directory]);
  return (
    <div className="breadcrumb-picker">
      {directory && (
        <button
          onClick={() =>
            setDirectory(directory.split("/").slice(0, -1).join("/"))
          }
        >
          {zh ? "上一级" : "Parent folder"}
        </button>
      )}
      {failed ? (
        <span role="alert">
          {zh ? "无法读取目录" : "Unable to load folder"}
        </span>
      ) : !entries ? (
        <span>{zh ? "加载中…" : "Loading…"}</span>
      ) : entries.length === 0 ? (
        <span>{zh ? "空文件夹" : "Empty folder"}</span>
      ) : (
        entries.map((entry) => (
          <button
            key={entry.path}
            onClick={() => {
              if (entry.kind === "directory") setDirectory(entry.path);
              else {
                close();
                void onSelect(entry);
              }
            }}
          >
            <PierreFileIcon path={entry.path} kind={entry.kind} />
            <span>{entry.name}</span>
          </button>
        ))
      )}
    </div>
  );
}
export function FileBreadcrumbs({
  api,
  active,
  rootName,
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
            <Menu
              className={index === parts.length - 1 ? "breadcrumb-current" : ""}
              label={label}
              triggerContent={label}
              popupAlign="start"
              items={[]}
              header={(close) => (
                <DirectoryPicker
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
            />
          )}
        </React.Fragment>
      ))}
    </div>
  );
}
