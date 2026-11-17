import { useUi } from "./provider.js";
import { fileIconMap, type IconAssociations } from "./file-icon-map.js";
import { fileIconAssets } from "./file-icon-assets.js";

/** Names (including parent/name) precede longest compound extensions. */
export function resolveFileIcon(path: string, kind: "file" | "directory" = "file", open = false, light = false): string {
  const parts = path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase().split("/");
  const name = parts.at(-1) ?? "";
  const qualified = parts.slice(-2).join("/");
  const lookup = (key: keyof IconAssociations, value: string): string | undefined => {
    const base = fileIconMap[key];
    const themed = light ? fileIconMap.light[key] : undefined;
    return (typeof themed === "object" ? themed[value] : undefined) ?? (typeof base === "object" ? base[value] : undefined);
  };
  if (kind === "directory") {
    const key = open ? "folderNamesExpanded" : "folderNames";
    return lookup(key, qualified) ?? lookup(key, name) ?? (open ? fileIconMap.folderExpanded : fileIconMap.folder) ?? "folder";
  }
  const exact = lookup("fileNames", qualified) ?? lookup("fileNames", name);
  if (exact) return exact;
  const segments = name.split(".");
  for (let index = 1; index < segments.length; index++) {
    const icon = lookup("fileExtensions", segments.slice(index).join("."));
    if (icon) return icon;
  }
  return fileIconMap.file ?? "file";
}

/** Local MIT-licensed Material Icon Theme, shared by every file surface. */
export function FileTypeIcon({ path, kind = "file", open = false }: { path: string; kind?: "file" | "directory"; open?: boolean }) {
  const { theme } = useUi();
  const dark = resolveFileIcon(path, kind, open);
  const light = resolveFileIcon(path, kind, open, true);
  return <svg className={`yomni-file-type-icon ${kind === "directory" ? "folder-icon" : "file-icon"}`} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false" data-file-icon={dark} data-file-icon-theme={theme}>
    <g className="yomni-file-icon-dark" style={theme === "light" ? { display: "none" } : undefined} dangerouslySetInnerHTML={{ __html: fileIconAssets[dark] ?? fileIconAssets.file! }} />
    <g className="yomni-file-icon-light" style={theme !== "light" ? { display: "none" } : undefined} dangerouslySetInnerHTML={{ __html: fileIconAssets[light] ?? fileIconAssets.file! }} />
  </svg>;
}
