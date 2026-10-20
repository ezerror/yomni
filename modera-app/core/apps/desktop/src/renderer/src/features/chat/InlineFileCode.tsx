import type { ReactNode } from "react";
import { FileReference } from "@modera/ui/files";
import { usePanels } from "../panels/PanelProvider";
import { inlineFilePath } from "./inline-file-path";

export function InlineFileCode({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string | undefined;
}) {
  const panels = usePanels();
  const path =
    !className && typeof children === "string"
      ? inlineFilePath(children)
      : undefined;
  return path ? (
    <FileReference
      path={path}
      onOpen={(target) => panels.openFile(target, "")}
    />
  ) : (
    <code className={className}>{children}</code>
  );
}
