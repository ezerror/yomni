import { fileLocationSuffix, type FileLocation } from "./file-location.js";
import type { ReactNode } from "react";
import { PierreFileIcon } from "./pierre-file-icon.js";
import { Tooltip } from "./tooltip.js";

export function FileReference({
  path,
  children,
  onOpen,
  location = {},
}: {
  path: string;
  location?: Omit<FileLocation, "path">;
  children?: ReactNode;
  onOpen(path: string): void;
}) {
  const name =
    path.replace(/\\/g, "/").replace(/\/+$/, "").split("/").at(-1) || path;
  return (
    <Tooltip content={path + fileLocationSuffix(location)} align="start">
      <a
        className="yomni-file-reference"
        href={path}
        onClick={(event) => {
          event.preventDefault();
          onOpen(path);
        }}
      >
        <PierreFileIcon path={path} color="inherit" />
        <span>
          {children ?? name}
          {typeof children === "string" &&
          children.endsWith(fileLocationSuffix(location))
            ? ""
            : fileLocationSuffix(location)}
        </span>
      </a>
    </Tooltip>
  );
}
