import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
export { FileTypeIcon } from "./file-icon.js";
import { FileTypeIcon } from "./file-icon.js";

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
        <button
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
        </button>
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
