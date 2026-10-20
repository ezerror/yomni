import type { ReactNode } from "react";
import { PierreFileIcon } from "./pierre-file-icon.js";
import { Tooltip } from "./tooltip.js";
import "./file-reference.css";

export function FileReference({
  path,
  children,
  onOpen,
}: {
  path: string;
  children?: ReactNode;
  onOpen(path: string): void;
}) {
  const name = path.replace(/\\/g, "/").replace(/\/+$/, "").split("/").at(-1) || path;
  return (
    <Tooltip content={path}>
      <a
        className="mu-file-reference"
        href={path}
        onClick={(event) => {
          event.preventDefault();
          onOpen(path);
        }}
      >
        <PierreFileIcon path={path} color="inherit" />
        <span>{children ?? name}</span>
      </a>
    </Tooltip>
  );
}
