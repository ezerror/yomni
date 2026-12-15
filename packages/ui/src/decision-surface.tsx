"use client";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ChevronUp,
  ListCollapse,
  MessageCircleQuestion,
  Minus,
  PanelBottom,
  ShieldCheck,
} from "./icons.js";
import { Tooltip } from "./tooltip.js";
import { IconButton } from "./primitives.js";
import { useLabel } from "./provider.js";
import { Tide } from "./workspace-motion.js";

/** Keep the same mounted plugin tree when changing placement, including unsent answers. */
export function DecisionSurface({
  kind,
  title,
  summary,
  children,
  pages,
}: {
  kind: "approval" | "question";
  title: string;
  summary: string;
  children: ReactNode;
  pages?: ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const [mount] = useState(() =>
    typeof document === "undefined" ? null : document.createElement("div"),
  );
  const [inline, setInline] = useState(false);
  const [parked, park] = useState(false);
  const [available, canDock] = useState(false);
  const t = useLabel();
  const Icon = kind === "approval" ? ShieldCheck : MessageCircleQuestion;
  useLayoutEffect(() => {
    const place = anchor.current;
    if (!place || !mount) return;
    const workspace = place.closest("[data-decision-workspace]");
    mount.className = "yomni-decision-mount";
    const arrange = () => {
      const dock = workspace?.querySelector<HTMLElement>(
        ":scope > .composer-with-accessory > [data-decision-dock]",
      );
      const target = (!inline && dock) || place;
      canDock(!!dock);
      if (mount.parentElement !== target) target.appendChild(mount);
    };
    arrange();
    // Stage switches can replace the composer while a question is waiting.
    const observer = new MutationObserver(arrange);
    if (workspace) {
      observer.observe(workspace, { childList: true });
      const composer = workspace.querySelector(
        ":scope > .composer-with-accessory",
      );
      if (composer) observer.observe(composer, { childList: true });
    }
    return () => {
      observer.disconnect();
      mount.remove();
    };
  }, [mount, inline]);
  const positionLabel = inline
    ? t("固定到输入框", "Pin to composer")
    : t("放在对话中", "Show in conversation");
  const parkLabel = t("稍后处理", "Review later");
  useLayoutEffect(() => {
    if (!mount) return;
    const frame = requestAnimationFrame(() => {
      const target = mount.querySelector<HTMLElement>(
        parked
          ? ".yomni-decision-resume"
          : kind === "question"
            ? "[data-choice],textarea"
            : ".yomni-decision",
      );
      if (
        target?.getClientRects().length &&
        mount.closest("[data-conversation-visible=false]") === null &&
        (!document.activeElement ||
          document.activeElement === document.body ||
          mount.contains(document.activeElement) ||
          (mount.parentElement?.hasAttribute("data-decision-dock") &&
            document.activeElement.closest(".composer")))
      ) {
        target.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [mount, parked, kind, inline]);
  const content = (
    <>
      {parked && (
        <button
          type="button"
          className="yomni-decision-resume"
          onClick={() => park(false)}
        >
          <Icon size={15} />
          <strong>{title}</strong>
          <span>{summary}</span>
          <ChevronUp size={14} />
        </button>
      )}
      <div
        className="yomni-decision"
        tabIndex={-1}
        hidden={parked}
        data-kind={kind}
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing
          ) {
            event.stopPropagation();
            event.preventDefault();
            park(true);
          }
        }}
      >
        <div className="yomni-decision-heading">
          <Icon size={15} />
          <strong>{title}</strong>
          {pages}
          <span className="yomni-decision-wave">
            <Tide duotone live={!parked} />
          </span>
          {available && (
            <Tooltip content={positionLabel}>
              <IconButton
                variant="quiet"
                size="small"
                aria-label={positionLabel}
                onClick={() => setInline(!inline)}
              >
                {inline ? (
                  <PanelBottom size={15} />
                ) : (
                  <ListCollapse size={15} />
                )}
              </IconButton>
            </Tooltip>
          )}
          <Tooltip content={parkLabel + " (Esc)"}>
            <IconButton
              size="small"
              variant="quiet"
              aria-label={t("稍后处理", "Review later")}
              onClick={() => park(true)}
            >
              <Minus size={15} />
            </IconButton>
          </Tooltip>
        </div>
        {children}
      </div>
    </>
  );
  return (
    <div className="yomni-decision-anchor" ref={anchor}>
      {mount ? createPortal(content, mount) : content}
    </div>
  );
}
