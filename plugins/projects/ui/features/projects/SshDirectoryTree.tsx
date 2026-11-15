import { useCallback, useEffect, useRef, useState } from "react";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { FileTreeView } from "@yomni/ui/files";

interface DirectoryListing {
  path: string;
  directories: readonly string[];
}
export interface DirectoryLocation {
  path?: string;
  revision: number;
}
const childPath = (parent: string, name: string) =>
  `${parent.replace(/\/$/, "")}/${name}`;
const ancestors = (path: string) => {
  const parts = path.split("/").filter(Boolean);
  return ["/", ...parts.map((_, i) => "/" + parts.slice(0, i + 1).join("/"))];
};

/** SSH owns directory loading; the shared file-manager tree owns presentation. */
export function SshDirectoryTree({
  connectionId,
  location,
  selectedPath,
  disabled,
  label,
  rootLabel,
  onSelect,
  onError,
  onLoaded,
  onBusy,
}: {
  connectionId: string;
  location: DirectoryLocation;
  selectedPath: string;
  disabled: boolean;
  label: string;
  rootLabel: string;
  onSelect(path: string): void;
  onError(): void;
  onLoaded(): void;
  onBusy(busy: boolean): void;
}) {
  const services = useApplicationServices();
  const [nodes, setNodes] = useState<Record<string, string>>({
    [rootLabel]: "/",
  });
  const [reveal, setReveal] = useState<{ path: string; revision: number }>();
  const cache = useRef(new Map<string, DirectoryListing>());
  const pending = useRef(new Map<string, Promise<DirectoryListing>>());
  const alive = useRef(true);
  const callbacks = useRef({ onSelect, onError, onLoaded, onBusy });
  callbacks.current = { onSelect, onError, onLoaded, onBusy };
  const treePath = useCallback(
    (path: string) => rootLabel + (path === "/" ? "" : path),
    [rootLabel],
  );
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const load = useCallback(
    async (path?: string): Promise<DirectoryListing> => {
      const key = path ?? "";
      const cached = cache.current.get(key);
      if (cached) return cached;
      let request = pending.current.get(key);
      if (!request) {
        request = services.ssh
          .browse(connectionId, path)
          .then((listing) => {
            if (alive.current) {
              cache.current.set(key, listing);
              cache.current.set(listing.path, listing);
            }
            return listing;
          })
          .finally(() => pending.current.delete(key));
        pending.current.set(key, request);
      }
      return request;
    },
    [connectionId, services],
  );
  const merge = useCallback(
    (listing: DirectoryListing, parent = treePath(listing.path)) => {
      if (!alive.current) return;
      setNodes((current) => ({
        ...current,
        [parent]: current[parent] ?? listing.path,
        ...Object.fromEntries(
          listing.directories.map((name) => [
            childPath(parent, name),
            childPath(listing.path, name),
          ]),
        ),
      }));
    },
    [treePath],
  );
  useEffect(() => {
    let current = true;
    callbacks.current.onBusy(true);
    void (async () => {
      try {
        // Resolve home, relative paths and symlinks through SSH, never in the UI.
        const target = await load(location.path);
        if (!current || !alive.current) return;
        merge(target);
        // Ancestors may allow traversal without directory listing permission.
        // Keep the known chain visible even when an ancestor cannot be listed.
        for (const path of ancestors(target.path)) {
          if (!current || !alive.current) return;
          setNodes((nodes) => ({ ...nodes, [treePath(path)]: path }));
          try {
            merge(await load(path));
          } catch {
            /* Expanding this ancestor later can retry its listing. */
          }
        }
        if (!current || !alive.current) return;
        callbacks.current.onSelect(target.path);
        callbacks.current.onLoaded();
        setReveal({ path: treePath(target.path), revision: location.revision });
      } catch {
        if (current && alive.current) callbacks.current.onError();
      } finally {
        if (current && alive.current) callbacks.current.onBusy(false);
      }
    })();
    return () => {
      current = false;
    };
  }, [location, load, merge, treePath]);
  const expand = async (path: string) => {
    if (disabled || !nodes[path]) return;
    try {
      merge(await load(nodes[path]), path);
      if (alive.current) callbacks.current.onLoaded();
    } catch {
      if (alive.current) callbacks.current.onError();
    }
  };
  const selected =
    nodes[treePath(selectedPath)] === selectedPath
      ? treePath(selectedPath)
      : Object.keys(nodes).find((path) => nodes[path] === selectedPath);
  return (
    <div className="ssh-directory-tree" inert={disabled} aria-busy={disabled}>
      <FileTreeView
        entries={Object.keys(nodes).map((path) => ({
          path,
          kind: "directory",
        }))}
        selected={selected}
        reveal={reveal}
        selectDirectories
        directoryClickBehavior="select"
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
