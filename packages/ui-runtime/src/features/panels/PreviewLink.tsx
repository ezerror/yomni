import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type { ComponentProps } from "react";
import { LinkPreview } from "@yomni/ui/link-preview";
import { WebsiteFavicon } from "@yomni/ui/agent-result-link";
import { FileReference, parseFileReference } from "@yomni/ui/files";
import { usePanels } from "./PanelProvider";

/** Capability routing keeps chat rendering independent of the installed preview plugin. */
export function PreviewLink({
  href,
  children,
  ...props
}: ComponentProps<"a">): React.JSX.Element {
  return (
    <NavigationLink href={href} {...props} fileIcon>
      {children}
    </NavigationLink>
  );
}

/** Tool result layouts supply their own icons; only navigation is injected. */
export function ToolResultLink({
  href,
  children,
  ...props
}: ComponentProps<"a">): React.JSX.Element {
  return (
    <NavigationLink href={href} {...props}>
      {children}
    </NavigationLink>
  );
}

function NavigationLink({
  href,
  children,
  fileIcon = false,
  ...props
}: ComponentProps<"a"> & { fileIcon?: boolean }): React.JSX.Element {
  const services = useApplicationServices();
  const loadPreview = (url: string) => services.linkPreview.get(url);
  const panels = usePanels();
  const reference = href ? parseFileReference(href) : undefined;
  if (
    reference &&
    props["data-open-external" as keyof typeof props] !== "true"
  ) {
    if (!fileIcon)
      return (
        <a
          {...props}
          href={href}
          onClick={(event) => {
            event.preventDefault();
            panels.openFile(reference.path, "", reference);
          }}
        >
          {children}
        </a>
      );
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
  const link = (
    <a
      {...props}
      className={
        [props.className, fileIcon ? "yomni-web-reference" : undefined]
          .filter(Boolean)
          .join(" ") || undefined
      }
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
      {fileIcon ? <span className="yomni-link-label">{children}</span> : children}
    </a>
  );
  if (fileIcon && href && /^(?:https?:|\/\/)/i.test(href)) {
    try {
      const url = new URL(href.startsWith("//") ? `https:${href}` : href);
      if (!url.username && !url.password)
        return (
          <LinkPreview
            href={url.href}
            load={loadPreview}
            onOpen={(address) => panels.openWeb(address, "")}
          >
            {link}
          </LinkPreview>
        );
    } catch {
      /* Keep malformed URLs as ordinary links. */
    }
  }
  return link;
}
