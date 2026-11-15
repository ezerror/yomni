import { useEffect, useRef, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { FileTreeView } from "@yomni/ui/files";

interface DirectoryListing {
  path: string;
  directories: readonly string[];
}

const childPath = (parent: string, name: string) =>
  `${parent.replace(/\/$/, "")}/${name}`;

/** SSH supplies the data; the shared file-manager tree owns presentation and keyboard behavior. */
export function SshDirectoryTree({
  connectionId,
  root,
  selectedPath,
  disabled,
  label,
  onSelect,
  onError,
  onLoaded,
}: {
  connectionId: string;
  root: DirectoryListing;
  selectedPath: string;
  disabled: boolean;
  label: string;
  onSelect(path: string): void;
  onError(): void;
  onLoaded(): void;
}) {
  const services = useApplicationServices();
  const [nodes, setNodes] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      root.directories.map((name) => [name, childPath(root.path, name)]),
    ),
  );
  const loaded = useRef(new Set<string>());
  const pending = useRef(new Set<string>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const expand = async (path: string) => {
    if (disabled || loaded.current.has(path) || pending.current.has(path))
      return;
    const remotePath = nodes[path];
    if (!remotePath) return;
    pending.current.add(path);
    try {
      const listing = await services.ssh.browse(connectionId, remotePath);
      if (!alive.current) return;
      loaded.current.add(path);
      onLoaded();
      setNodes((current) => ({
        ...current,
        ...Object.fromEntries(
          listing.directories.map((name) => [
            childPath(path, name),
            childPath(listing.path, name),
          ]),
        ),
      }));
    } catch {
      if (alive.current) onError();
    } finally {
      pending.current.delete(path);
    }
  };
  const selected = Object.keys(nodes).find(
    (path) => nodes[path] === selectedPath,
  );
  return (
    <div className="ssh-directory-tree" inert={disabled} aria-busy={disabled}>
      <FileTreeView
        entries={Object.keys(nodes).map((path) => ({
          path,
          kind: "directory",
        }))}
        selected={selected}
        selectDirectories
        label={label}
        onOpen={(path) => {
          if (!disabled && nodes[path]) onSelect(nodes[path]);
        }}
        onExpand={(path) => {
          void expand(path);
        }}
        onError={onError}
      />
    </div>
  );
}
