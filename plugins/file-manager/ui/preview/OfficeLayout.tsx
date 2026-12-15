import React, { useLayoutEffect, useRef, useState } from "react";
import type { LayoutProps } from "./office-layout";
import { first } from "./office-layout";
import { WordLayout, wordWidth } from "./WordLayout";
import { SheetLayout } from "./SheetLayout";
import { SlideLayout, slideSize } from "./SlideLayout";

export function canPreview(page: LayoutProps["page"]) {
  const { part, doc } = page.source;
  if (part.startsWith("xl/"))
    return page.rows.length * (page.rows[0]?.length ?? 0) <= 12000;
  if (part.startsWith("ppt/"))
    return !!first(doc, "spTree") && !!first(doc, "xfrm");
  return !!first(doc, "body");
}

export class LayoutFallback extends React.Component<
  { children: React.ReactNode; fallback: React.ReactNode; onError(): void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function OfficeLayout(props: LayoutProps & { zoom: number }) {
  const { page, active, select, edit, zoom } = props;
  const sheet = page.source.part.startsWith("xl/"),
    slide = page.source.part.startsWith("ppt/");
  const ref = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  useLayoutEffect(() => {
    const container = ref.current!,
      scroll = container.parentElement!;
    const width = sheet
      ? container.scrollWidth
      : slide
        ? slideSize(page).width
        : wordWidth(page);
    const resize = () =>
      setFit(
        Math.max(
          sheet ? 0.52 : 0.2,
          Math.min((scroll.clientWidth - (sheet ? 0 : 24)) / width, 1),
        ),
      );
    resize();
    scroll.scrollTo(0, 0);
    const observer = new ResizeObserver(resize);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [page]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && active) {
      e.preventDefault();
      edit(active);
      return;
    }
    if (
      !sheet ||
      !["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].includes(e.key)
    )
      return;
    const rows = page.rows;
    const dr = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const dc = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    let r = active ? rows.findIndex((row) => row.includes(active)) : 0;
    let c = active ? (rows[r]?.indexOf(active) ?? 0) : 0;
    if (active) {
      r += dr;
      c += dc;
    }
    e.preventDefault();
    while (rows[r]?.[c]) {
      const field = rows[r]![c]!;
      const el = ref.current?.querySelector(
        '[data-address="' + field.address + '"]',
      );
      if (el) {
        select(field);
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        return;
      }
      r += dr;
      c += dc;
    }
  };
  return (
    <div
      ref={ref}
      className="office-layout"
      tabIndex={0}
      onKeyDown={move}
      style={{ zoom: zoom || fit }}
    >
      {sheet ? (
        <SheetLayout {...props} />
      ) : slide ? (
        <SlideLayout {...props} />
      ) : (
        <WordLayout {...props} />
      )}
    </div>
  );
}
