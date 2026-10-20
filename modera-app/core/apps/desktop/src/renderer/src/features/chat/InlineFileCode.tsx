import type { ReactNode } from "react";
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
          {children}
        </PreviewLink>
      ) : (
        children
      )}
    </code>
  );
}
