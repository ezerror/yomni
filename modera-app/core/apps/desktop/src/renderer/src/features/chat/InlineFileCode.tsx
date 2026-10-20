import type { ReactNode } from "react";
export function InlineFileCode({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string | undefined;
}) {
  return <code className={className}>{children}</code>;
}
