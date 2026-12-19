import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useState, type ComponentProps } from "react";
import { LinkPreview } from "@yomni/ui/link-preview";
import { WebsiteFavicon } from "@yomni/ui/agent-result-link";
import { FileReference, parseFileReference } from "@yomni/ui/files";
import { usePanelReader } from "./PanelProvider";
import { LoadedImagePreview } from "../../media/ImagePreview";
import {
  useWorkspaceImage,
  workspaceImageMime,
} from "../../media/workspace-image";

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
  const readPanels = usePanelReader();
  const reference = href ? parseFileReference(href) : undefined;
  const [expandedPath, setExpandedPath] = useState<string>();
  const loadImage = useWorkspaceImage(reference?.path ?? "");
  if (
    reference &&
    props["data-open-external" as keyof typeof props] !== "true"
  ) {
    const { path, line } = reference;
    const fileName = path.split(/[\\/]/).at(-1) || path;
    const openFile = () => readPanels().openFile(path, "", reference);
    const followFile = () => {
      if (!line && workspaceImageMime(path)) setExpandedPath(path);
      else openFile();
    };
    const link = !fileIcon ? (
      <a
        {...props}
        href={href}
        onClick={(event) => {
          event.preventDefault();
          followFile();
        }}
      >
        {children}
      </a>
    ) : (
      <FileReference path={path} location={reference} onOpen={followFile}>
        {children === href ? undefined : children}
      </FileReference>
    );
    const close = () => setExpandedPath(undefined);
    return (
      <>
        {link}
        {expandedPath === path && (
          <LoadedImagePreview
            key={path}
            load={loadImage}
            alt={fileName}
            fileName={fileName}
            onClose={close}
            onOpen={openFile}
            onLoadFailure={() => {
              close();
              openFile();
            }}
          />
        )}
      </>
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
          if (event.button === 1) readPanels().openWeb(href, "");
        }
      }}
      onClick={(event) => {
        if (href && /^(?:https?:|\/\/)/i.test(href)) {
          event.preventDefault();
          readPanels().openWeb(href, "");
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
      {fileIcon ? (
        <span className="yomni-link-label">{children}</span>
      ) : (
        children
      )}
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
            onOpen={(address) => readPanels().openWeb(address, "")}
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
