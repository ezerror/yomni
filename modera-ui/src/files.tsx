import { Tooltip } from "./tooltip.js";
import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Database,
  File,
  FileCode2,
  FileCog,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Image,
  Package,
  TerminalSquare,
} from "lucide-react";

/** Shared by workspace browsing and change review. Does not read files. */
export function FileTypeIcon({
  path,
  kind = "file",
  open = false,
}: {
  path: string;
  kind?: "file" | "directory";
  open?: boolean;
}) {
  if (kind === "directory")
    return open ? (
      <FolderOpen className="folder-icon" />
    ) : (
      <Folder className="folder-icon" />
    );
  const name = path.split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
  const ext = name.split(".").at(-1) ?? "";
  if (["dockerfile", ".gitignore", ".ignore", ".gitattributes"].includes(name))
    return <FileCog className="config-icon" />;
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "ico"].includes(ext))
    return <Image className="image-icon" />;
  if (["md", "markdown", "txt", "log"].includes(ext))
    return <FileText className="text-icon" />;
  if (["json", "jsonc", "json5"].includes(ext))
    return <FileJson className="json-icon" />;
  if (["sql", "sqlite", "db"].includes(ext))
    return <Database className="database-icon" />;
  if (["sh", "bash", "zsh", "fish", "ps1", "psm1"].includes(ext))
    return <TerminalSquare className="shell-icon" />;
  if (["yaml", "yml", "toml", "ini", "properties"].includes(ext))
    return <FileCog className="config-icon" />;
  if (["lock", "zip", "tar", "gz", "7z"].includes(ext))
    return <Package className="package-icon" />;
  if (
    [
      "js",
      "jsx",
      "ts",
      "tsx",
      "css",
      "html",
      "py",
      "rs",
      "go",
      "java",
      "c",
      "cpp",
      "h",
      "hpp",
      "cs",
      "php",
      "rb",
      "lua",
      "xml",
      "diff",
      "patch",
    ].includes(ext)
  )
    return <FileCode2 className="code-icon" />;
  return <File />;
}
export interface FileNavigationItem {
  path: string;
  added?: number;
  removed?: number;
  status?: string;
}
interface Branch {
  path: string;
  name: string;
  children: Map<string, Branch>;
  item?: FileNavigationItem;
}
export function FileNavigationTree({
  items,
  selected,
  onSelect,
  label = "Files",
}: {
  items: readonly FileNavigationItem[];
  selected?: string;
  onSelect(path: string): void;
  label?: string;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const root: Branch = { path: "", name: "", children: new Map() };
  for (const item of items) {
    let branch = root;
    for (const part of item.path.replace(/\\/g, "/").split("/")) {
      if (!branch.children.has(part))
        branch.children.set(part, {
          name: part,
          path: branch.path ? `${branch.path}/${part}` : part,
          children: new Map(),
        });
      branch = branch.children.get(part)!;
    }
    branch.item = item;
  }
  const render = (branch: Branch, depth: number): React.ReactNode => {
    const directory = !branch.item,
      open = !collapsed.has(branch.path);
    return (
      <div
        key={branch.path}
        role="treeitem"
        aria-expanded={directory ? open : undefined}
        aria-selected={!directory ? selected === branch.path : undefined}
      >
        <Tooltip content={branch.path}><button
          type="button"
          className={`mu-file-nav-row${selected === branch.path ? " active" : ""}`}
          style={{ paddingLeft: 8 + depth * 13 }}

          onClick={() => {
            if (!directory) onSelect(branch.path);
            else
              setCollapsed((current) => {
                const next = new Set(current);
                next.has(branch.path)
                  ? next.delete(branch.path)
                  : next.add(branch.path);
                return next;
              });
          }}
        >
          {directory ? (
            open ? (
              <ChevronDown />
            ) : (
              <ChevronRight />
            )
          ) : (
            <span className="mu-file-nav-spacer" />
          )}
          <FileTypeIcon
            path={branch.path}
            kind={directory ? "directory" : "file"}
            open={open}
          />
          <span className="mu-file-nav-name">{branch.name}</span>
          {branch.item && (
            <span className="mu-file-nav-stats">
              <span className="added">+{branch.item.added ?? 0}</span>
              <span className="removed">−{branch.item.removed ?? 0}</span>
            </span>
          )}
        </button></Tooltip>
        {directory && open && (
          <div role="group">
            {[...branch.children.values()].map((child) =>
              render(child, depth + 1),
            )}
          </div>
        )}
      </div>
    );
  };
  return (
    <nav className="mu-file-navigation" role="tree" aria-label={label}>
      {[...root.children.values()].map((branch) => render(branch, 0))}
    </nav>
  );
}
