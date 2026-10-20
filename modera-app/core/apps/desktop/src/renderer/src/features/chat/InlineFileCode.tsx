import type { ReactNode } from "react";
import { FileText } from "@modera/ui/icons";
import { PreviewLink } from "../panels/PreviewLink";
import { inlineFilePath } from "./inline-file-path";

export function InlineFileCode({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string | undefined;
}) {
  const path =
    !className && typeof children === "string"
      ? inlineFilePath(children)
      : undefined;
  return (
    <code className={className}>
      {path ? (
        <PreviewLink
          href={path}
          className="inline-file-path"
          aria-label={String(children)}
        >
          <FileText
            size={12}
            className="inline-file-path-icon"
            aria-hidden="true"
          />
          {children}
        </PreviewLink>
      ) : (
        children
      )}
    </code>
  );
}
