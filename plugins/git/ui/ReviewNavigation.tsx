import React, { useLayoutEffect, useRef } from "react";
import { useVirtualizer } from "@pierre/diffs/react";

/** Keep the selected heading aligned while asynchronous diff heights settle.
 * User input ends anchoring immediately; ordinary scrolling is never overridden.
 */
export function ReviewNavigation({ target }: { target?: { path: string } }) {
  const marker = useRef<HTMLSpanElement>(null);
  const virtualizer = useVirtualizer();
  useLayoutEffect(() => {
    const main = marker.current?.closest<HTMLElement>(".review-main");
    if (!main || !virtualizer) return;
    // Keep the initial render small. On entry, queue a wider range at the
    // current position so a fast first wheel tick already has painted rows.
    // Keyboard, touch and restored scroll use the same budget on first scroll.
    const expand = (event: Event) => {
      stop();
      virtualizer.config.overscrollSize = 1600;
      if (event.type === "pointerenter" && main.scrollTop === 0)
        virtualizer.scrollTo({ top: 0 });
    };
    function stop() {
      main?.removeEventListener("pointerenter", expand);
      main?.removeEventListener("scroll", expand);
    }
    main.addEventListener("pointerenter", expand, { passive: true });
    main.addEventListener("scroll", expand, { passive: true });
    return stop;
  }, [virtualizer]);
  useLayoutEffect(() => {
    const main = marker.current?.closest<HTMLElement>(".review-main");
    const section = Array.from(
      main?.querySelectorAll<HTMLElement>(".review-section") ?? [],
    ).find((element) => element.dataset.file === target?.path);
    if (!main || !section || !virtualizer) return;
    let frame = 0,
      stopped = false;
    const align = () => {
      if (stopped || main.closest(".review-retained[inert]")) return;
      virtualizer.markDOMDirty();
      const offset =
        section.getBoundingClientRect().top - main.getBoundingClientRect().top;
      if (Math.abs(offset) > 1)
        virtualizer.scrollTo({
          top: main.scrollTop + offset,
          behavior: "instant",
        });
    };
    const queue = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(align);
    };
    const observer = new ResizeObserver(queue);
    for (const element of main.querySelectorAll(".review-section"))
      observer.observe(element);
    const stop = () => {
      stopped = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
    for (const type of ["wheel", "pointerdown", "touchstart", "keydown"])
      main.addEventListener(type, stop, { passive: true });
    queue();
    return () => {
      stop();
      for (const type of ["wheel", "pointerdown", "touchstart", "keydown"])
        main.removeEventListener(type, stop);
    };
  }, [target, virtualizer]);
  return <span ref={marker} style={{ display: "none" }} />;
}
