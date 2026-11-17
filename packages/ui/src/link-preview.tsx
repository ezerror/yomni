import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import { HoverCard } from "radix-ui";
import { ArrowUpRight } from "./icons.js";
import { WebsiteFavicon } from "./agent-result-link.js";
import { useUi } from "./provider.js";

export interface LinkPreviewData {
  url: string;
  site: string;
  title: string;
  description: string;
  image?: string;
}

/** Only the card's open action shares the original anchor's navigation. */
export function LinkPreview({
  href,
  load,
  onOpen,
  children,
}: {
  href: string;
  load: (url: string) => Promise<LinkPreviewData>;
  onOpen?: (url: string) => void;
  children: ReactElement;
}) {
  const { portal, locale, motion } = useUi();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<LinkPreviewData>();
  const [pending, setPending] = useState(false);
  const [failedImage, setFailedImage] = useState<string>();
  const dismissed = useRef(false);
  const id = useId();
  const host = new URL(href).hostname.replace(/^www\./, "");
  useEffect(() => {
    setData(undefined);
    setFailedImage(undefined);
  }, [href]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setPending(true);
    void Promise.resolve()
      .then(() => load(href))
      .then((value) => {
        if (active) setData(value);
      })
      .catch(() => {
        if (active)
          setData({ url: href, site: host, title: host, description: "" });
      })
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
    };
  }, [open, href, host, load]);
  return (
    <HoverCard.Root
      open={open}
      onOpenChange={(next) => {
        if (!next || !dismissed.current) setOpen(next);
      }}
      openDelay={350}
      closeDelay={180}
    >
      <HoverCard.Trigger
        asChild
        onPointerLeave={() => {
          dismissed.current = false;
        }}
        onFocus={() => {
          dismissed.current = false;
          setOpen(true);
        }}
        onBlur={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            document.getElementById(id)?.contains(event.relatedTarget)
          ) {
            event.preventDefault();
            return;
          }
          setOpen(false);
        }}
        aria-describedby={open ? id : undefined}
      >
        {children}
      </HoverCard.Trigger>
      <HoverCard.Portal container={portal}>
        <HoverCard.Content
          id={id}
          asChild
          className="yomni-link-preview"
          data-motion={motion}
          side="top"
          align="start"
          sideOffset={10}
          collisionPadding={12}
          onEscapeKeyDown={() => {
            dismissed.current = true;
            setOpen(false);
          }}
          onPointerDownOutside={() => setOpen(false)}
        >
          <div>
            {data?.image && data.image !== failedImage && (
              <div className="yomni-link-preview-cover">
                <img
                  src={data.image}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={() => setFailedImage(data.image)}
                />
              </div>
            )}
            <div className="yomni-link-preview-body" aria-busy={pending}>
              <div className="yomni-link-preview-site">
                <WebsiteFavicon href={href} />
                <span>{data?.site || host}</span>
                <a
                  className="yomni-link-preview-open"
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={locale === "en" ? "Open link" : "打开链接"}
                  onClick={(event) => {
                    if (onOpen) {
                      event.preventDefault();
                      onOpen(href);
                    }
                    dismissed.current = true;
                    setOpen(false);
                  }}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return;
                    if (onOpen) {
                      event.preventDefault();
                      onOpen(href);
                    }
                    dismissed.current = true;
                    setOpen(false);
                  }}
                  onBlur={() => setOpen(false)}
                >
                  <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              </div>
              <div className="yomni-link-preview-title">{data?.title || host}</div>
              {data?.description && (
                <div className="yomni-link-preview-description">
                  {data.description}
                </div>
              )}
              {!data && pending && (
                <div className="yomni-link-preview-loading" role="status">
                  {locale === "en" ? "Loading preview…" : "正在加载预览…"}
                </div>
              )}
            </div>
          </div>
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
