"use client";
import { OverlayHostContext, PopoverModalContext } from "./overlay-context.js";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { Info, X } from "./icons.js";
import { Dialog as RDialog } from "radix-ui";
import { Tooltip } from "./tooltip.js";
import { cx, useUi, UiProvider } from "./provider.js";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** Control to focus on close when the original invoker is transient. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  footerStart?: ReactNode;
  headerActions?: ReactNode;
  icon?: ReactNode;
  size?: "default" | "wide" | "compact" | "form";
  className?: string;
  presentation?: "modal" | "inline";
}

function deepActiveElement(ownerDocument: Document | undefined) {
  let active = ownerDocument?.activeElement;
  while (active?.shadowRoot?.activeElement)
    active = active.shadowRoot.activeElement;
  const view = ownerDocument?.defaultView;
  return view && active instanceof view.HTMLElement ? active : null;
}

const nativeOverlayStyle = {
  width: "auto",
  height: "auto",
  margin: 0,
  padding: 0,
  border: 0,
  overflow: "visible",
  color: "inherit",
};

function showNativeOverlay(overlay: HTMLDivElement | null) {
  if (overlay?.showPopover && !overlay.matches(":popover-open"))
    overlay.showPopover();
}

export function Dialog({
  open,
  onOpenChange,
  onEscapeKeyDown,
  returnFocusRef,
  title,
  description,
  children,
  footer,
  footerStart,
  headerActions,
  icon,
  size = "default",
  className,
  presentation = "modal",
}: DialogProps) {
  const { portal, locale } = useUi();
  const registerPopoverModal = useContext(PopoverModalContext);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const modalOpen = open && presentation === "modal";
  useLayoutEffect(
    () => (modalOpen ? registerPopoverModal?.() : undefined),
    [modalOpen, registerPopoverModal],
  );
  // Capture before child autoFocus can replace the invoking control during commit.
  if (modalOpen && !wasOpen.current)
    returnFocus.current = deepActiveElement(
      portal?.ownerDocument ??
        layer?.ownerDocument ??
        (typeof document === "undefined" ? undefined : document),
    );
  wasOpen.current = modalOpen;
  if (presentation === "inline")
    return (
      <section
        className={cx(
          "yomni-dialog",
          "yomni-dialog-inline",
          size !== "default" && `yomni-dialog-${size}`,
          className,
        )}
        aria-label={title}
      >
        <header className="yomni-dialog-header">
          <span className="yomni-dialog-icon" aria-hidden="true">
            {icon ?? <Info size={16} />}
          </span>
          <div className="yomni-dialog-heading">
            <h2>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          {headerActions}
        </header>
        <div className="yomni-dialog-body">{children}</div>
        {(footer || footerStart) && (
          <footer className="yomni-dialog-footer">
            {footerStart && (
              <div className="yomni-dialog-footer-start">{footerStart}</div>
            )}
            {footer && (
              <div className="yomni-dialog-footer-actions">{footer}</div>
            )}
          </footer>
        )}
      </section>
    );
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal container={portal ?? undefined}>
        {/* Keep card and popup wheel events within Radix's scroll-lock boundary, including ShadowRoots. */}
        <RDialog.Overlay
          className="yomni-dialog-overlay"
          popover={registerPopoverModal ? "manual" : undefined}
          ref={registerPopoverModal ? showNativeOverlay : undefined}
          style={registerPopoverModal ? nativeOverlayStyle : undefined}
        >
          <RDialog.Content
            ref={setLayer}
            className="yomni-dialog-layer"
            data-ui-overlay="dialog"
            style={{
              position: "fixed",
              inset: 0,
              zIndex: "calc(var(--yomni-z-popup) + 11)",
              pointerEvents: "none",
              outline: "none",
            }}
            onEscapeKeyDown={(event) => {
              onEscapeKeyDown?.(event);
              // Let an open public popup consume Escape before dismissing the
              // dialog that contains it. Its ordinary key handler closes it.
              if (
                layer?.querySelector(
                  '.yomni-popover-morph:popover-open, [data-ui-overlay="popover"][data-state="open"]',
                )
              )
                event.preventDefault();
            }}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              (event.currentTarget as HTMLElement).focus({
                preventScroll: true,
              });
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const preferred = returnFocusRef?.current;
              const target = preferred?.isConnected
                ? preferred
                : returnFocus.current;
              returnFocus.current = null;
              if (target?.isConnected) target.focus({ preventScroll: true });
            }}
          >
            <OverlayHostContext.Provider value={layer}>
              <UiProvider inheritTheme>
                <div
                  className={cx(
                    "yomni-dialog",
                    size !== "default" && `yomni-dialog-${size}`,
                    className,
                  )}
                  style={{ zIndex: 0, pointerEvents: "auto" }}
                >
                  <header className="yomni-dialog-header">
                    <span className="yomni-dialog-icon" aria-hidden="true">
                      {icon ?? <Info size={16} />}
                    </span>
                    <div className="yomni-dialog-heading">
                      <RDialog.Title>{title}</RDialog.Title>
                      {description && (
                        <RDialog.Description>{description}</RDialog.Description>
                      )}
                    </div>
                    {headerActions}
                    <Tooltip content={locale === "en" ? "Close" : "关闭"}>
                      <RDialog.Close
                        className="yomni-dialog-close"
                        aria-label={locale === "en" ? "Close" : "关闭"}
                      >
                        <X size={14} />
                      </RDialog.Close>
                    </Tooltip>
                  </header>
                  <div className="yomni-dialog-body">{children}</div>
                  {(footer || footerStart) && (
                    <footer className="yomni-dialog-footer">
                      {footerStart && (
                        <div className="yomni-dialog-footer-start">
                          {footerStart}
                        </div>
                      )}
                      {footer && (
                        <div className="yomni-dialog-footer-actions">
                          {footer}
                        </div>
                      )}
                    </footer>
                  )}
                </div>
              </UiProvider>
            </OverlayHostContext.Provider>
          </RDialog.Content>
        </RDialog.Overlay>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

export function DialogSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx("yomni-dialog-section", className)}>
      <header className="yomni-dialog-section-heading">
        <div>
          <h3>{title}</h3>
          {description && <p>{description}</p>}
        </div>
        {actions && <div>{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function DialogNotice({
  children,
  tone = "default",
}: {
  children: ReactNode;
  tone?: "default" | "error" | "success" | "warning";
}) {
  return (
    <div
      className={cx(
        "yomni-dialog-notice",
        tone !== "default" && `yomni-dialog-notice-${tone}`,
      )}
      role={tone === "error" ? "alert" : "status"}
    >
      {children}
    </div>
  );
}

export function DialogInset({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx("yomni-dialog-inset", className)}>
      {children}
    </section>
  );
}
