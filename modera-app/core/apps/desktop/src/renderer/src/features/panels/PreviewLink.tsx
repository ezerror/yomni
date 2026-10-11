import type { ComponentProps } from "react";
import { WebsiteFavicon } from "@modera/ui";
import { usePanels } from "./PanelProvider";
/** Capability routing keeps chat rendering independent of the installed preview plugin. */
export function PreviewLink({
  href,
  children,
  ...props
}: ComponentProps<"a">): React.JSX.Element {
  const panels = usePanels();
  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => {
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
          (/^[a-zA-Z]:[\\/]/.test(localPath) ||
            localPath.startsWith("/") ||
            localPath.startsWith("./")) &&
          panels.openFile(
            localPath,
            localPath.replace(/\\/g, "/").split("/").at(-1) || localPath,
          )
        ) {
          event.preventDefault();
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
            if (
              panels.openFile(
                path,
                path.replace(/\\/g, "/").split("/").at(-1) || path,
              )
            )
              event.preventDefault();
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
