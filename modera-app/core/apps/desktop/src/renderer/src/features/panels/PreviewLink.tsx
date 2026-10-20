import type { ComponentProps } from "react";
import { WebsiteFavicon } from "@modera/ui";
import { FileReference } from "@modera/ui/files";
import { inlineFilePath } from "../chat/inline-file-path";
import { usePanels } from "./PanelProvider";
/** Capability routing keeps chat rendering independent of the installed preview plugin. */
export function PreviewLink({
  href,
  children,
  ...props
}: ComponentProps<"a">): React.JSX.Element {
  const panels = usePanels();
  let filePath: string | undefined;
  try {
    const decoded = decodeURIComponent(href ?? "");
    filePath = decoded.startsWith("file:")
      ? decodeURIComponent(new URL(decoded).pathname).replace(
          /^\/([a-z]:\/)/i,
          "$1",
        )
      : inlineFilePath(decoded, true);
  } catch {
    /* Malformed links retain the ordinary link rendering. */
  }
  if (
    filePath &&
    props["data-open-external" as keyof typeof props] !== "true"
  ) {
    const label =
      typeof children === "string" &&
      (children === href || !!inlineFilePath(children))
        ? undefined
        : children;
    return (
      <FileReference
        path={filePath}
        onOpen={(path) => panels.openFile(path, "")}
      >
        {label}
      </FileReference>
    );
  }
  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noreferrer"
      onAuxClick={(event) => {
        if (href && /^(?:https?:|\/\/)/i.test(href)) {
          event.preventDefault();
          if (event.button === 1) panels.openWeb(href, "");
        }
      }}
      onClick={(event) => {
        if (href && /^(?:https?:|\/\/)/i.test(href)) {
          event.preventDefault();
          panels.openWeb(href, "");
          return;
        }
        if (event.currentTarget.dataset.openExternal === "true") return;
        if (
          !href ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        let localPath = href;
        try {
          localPath = decodeURIComponent(href);
        } catch {
          /* Keep malformed percent escapes as literal path text. */
        }
        if (
          /^[a-zA-Z]:[\\/]/.test(localPath) ||
          localPath.startsWith("/") ||
          localPath.startsWith("./")
        ) {
          event.preventDefault();
          panels.openFile(
            localPath,
            localPath.replace(/\\/g, "/").split("/").at(-1) || localPath,
          );
          return;
        }
        try {
          const url = new URL(href);
          if (
            ["http:", "https:"].includes(url.protocol) &&
            !url.username &&
            !url.password &&
            panels.openWeb(url.href, url.hostname)
          )
            event.preventDefault();
          else if (url.protocol === "file:") {
            const path = decodeURIComponent(url.pathname).replace(
              /^\/([a-zA-Z]:\/)/,
              "$1",
            );
            event.preventDefault();
            panels.openFile(
              path,
              path.replace(/\\/g, "/").split("/").at(-1) || path,
            );
          }
        } catch {
          /* Other schemes keep their normal anchor behavior. */
        }
      }}
    >
      {!props["aria-label"] && <WebsiteFavicon href={href} />}
      {children}
    </a>
  );
}
