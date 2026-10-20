import type { ComponentProps } from "react";
import { WebsiteFavicon } from "@modera/ui";
import { FileReference, parseFileReference } from "@modera/ui/files";
import { usePanels } from "./PanelProvider";
/** Capability routing keeps chat rendering independent of the installed preview plugin. */
export function PreviewLink({
  href,
  children,
  ...props
}: ComponentProps<"a">): React.JSX.Element {
  const panels = usePanels();
  const reference = href ? parseFileReference(href) : undefined;
  if (
    reference &&
    props["data-open-external" as keyof typeof props] !== "true"
  ) {
    return (
      <FileReference
        path={reference.path}
        location={reference}
        onOpen={(path) => panels.openFile(path, "", reference)}
      >
        {children === href ? undefined : children}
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
      }}
    >
      {!props["aria-label"] && <WebsiteFavicon href={href} />}
      {children}
    </a>
  );
}
