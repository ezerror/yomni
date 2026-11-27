import { FileTreeView } from "./pierre-file-tree.js";
export { PierreFileIcon } from "./pierre-file-icon.js";
export {
  parseFileReference,
  fileLocationSuffix,
  type FileLocation,
} from "./file-location.js";
export { FileReference } from "./file-reference.js";
export { FileTypeIcon } from "./lazy-file-icon.js";
export { filePathLabels } from "./file-path-labels.js";
export {
  FileTreeView,
  type FileTreeEntry,
  type FileTreeViewProps,
} from "./pierre-file-tree.js";
export { scrollbarShadowStyles } from "./scrollbar-shadow-styles.js";
export interface FileNavigationItem {
  path: string;
  added?: number;
  removed?: number;
  status?: string;
}
export function FileNavigationTree({
  items,
  selected,
  onSelect,
  theme,
  label = "Files",
}: {
  items: readonly FileNavigationItem[];
  selected?: string;
  theme?: "light" | "dark";
  onSelect(path: string): void;
  label?: string;
}) {
  return (
    <FileTreeView
      entries={items}
      selected={selected}
      onOpen={onSelect}
      label={label}
      theme={theme}
      initiallyOpen
    />
  );
}

export {
  pierreThemeStyles,
  pierreThemeVariables,
} from "./pierre-theme-styles.js";
