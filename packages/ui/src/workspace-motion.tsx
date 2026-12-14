"use client";
import { useRef, useLayoutEffect } from "react";
import { useUiMotion } from "./provider.js";
export function Tide({
  live = false,
  className = "",
}: {
  live?: boolean;
  className?: string;
}) {
  const { reduced, speed, intensity } = useUiMotion(),
    ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    let el = ref.current!,
      box = el.parentElement!,
      paths = [...el.children],
      frame = 0,
      mx = 0,
      my = 0,
      tx = 0,
      ty = 0,
      ts = 0,
      elapsed = 0,
      first = true,
      stop = false;
    function draw(t: number) {
      if (stop) return;
      frame = 0;
      if (t - ts < 31 && !first) {
        frame = requestAnimationFrame(draw);
        return;
      }
      if (!first) elapsed += Math.min(64, t - ts);
      first = false;
      ts = t;
      mx += (tx - mx) * 0.11;
      my += (ty - my) * 0.11;
      const u =
        live && !reduced && intensity > 0 ? elapsed * speed * 0.00065 : 0;
      for (let i = 0; i < paths.length; i++) {
        const a = i / (paths.length - 1),
          f = a * 2 - 1;
        let d = "";
        for (let j = 0; j <= 104; j++) {
          let r = j / 104,
            x = r * 600,
            env = Math.sin(r * Math.PI);
          let y =
            78 +
            f * 15 +
            env *
              intensity *
              (32 * Math.sin(6.9 * r + 0.9 + f * 1.35 + u) +
                17 * Math.cos(11.2 * r - 1.1 + f * 0.72 - u * 0.66) +
                7 * Math.sin(14 * r + f * 1.3 + mx * 2.8) +
                my * 15 * Math.cos(7 * r + f * 2));
          d += (j ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
        }
        paths[i]!.setAttribute("d", d);
      }
      if (
        !reduced &&
        intensity > 0 &&
        (live || Math.abs(tx - mx) + Math.abs(ty - my) > 0.006)
      )
        frame = requestAnimationFrame(draw);
    }
    const move = (e: PointerEvent | null) => {
      if (reduced || !intensity) return;
      const r = box.getBoundingClientRect();
      if (!r.width || !r.height) return;
      tx = e ? (e.clientX - r.x) / r.width - 0.5 : 0;
      ty = e ? (e.clientY - r.y) / r.height - 0.5 : 0;
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const leave = () => move(null);
    const observer =
      live &&
      !reduced &&
      intensity > 0 &&
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([entry]) => {
            if (!entry || stop) return;
            if (!entry.isIntersecting) {
              cancelAnimationFrame(frame);
              frame = 0;
            } else if (!frame) frame = requestAnimationFrame(draw);
          })
        : undefined;
    observer?.observe(el);
    draw(0);
    box.addEventListener("pointermove", move);
    box.addEventListener("pointerleave", leave);
    return () => {
      stop = true;
      observer?.disconnect();
      cancelAnimationFrame(frame);
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerleave", leave);
    };
  }, [live, reduced, speed, intensity]);
  return (
    <svg
      ref={ref}
      className={"yomni-tide " + className}
      viewBox="0 0 600 150"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {Array.from({ length: 24 }, (_, j) => (
        <path
          key={j}
          style={{
            stroke:
              "color-mix(in srgb,var(--yomni-accent) " +
              (78 - j * 2.65) +
              "%,var(--yomni-ink))",
            opacity: 1 - Math.abs(j - 12) * 0.04,
          }}
        />
      ))}
    </svg>
  );
}

/** Capture only on explicit appearance changes. No snapshot polling or cloned plugin DOM. */
export function useThemeSweep() {
  const { reduced, duration } = useUiMotion();
  return (apply: () => void) => {
    if (reduced || !document.startViewTransition || document.hidden) {
      apply();
      return;
    }
    const bounds = document.activeElement?.getBoundingClientRect();
    const anchor =
      bounds?.width && bounds.width < window.innerWidth * 0.8
        ? bounds.x +
          bounds.width / 2 +
          "px " +
          (bounds.y + bounds.height / 2) +
          "px"
        : "78% 14%";
    const transition = document.startViewTransition(apply);
    const id = crypto.randomUUID();
    document.documentElement.dataset.yomniSweep = id;
    void transition.finished
      .finally(() => {
        if (document.documentElement.dataset.yomniSweep === id)
          delete document.documentElement.dataset.yomniSweep;
      })
      .catch(() => {});
    void transition.ready
      .then(() => {
        document.documentElement.animate(
          [
            {
              clipPath: "circle(0% at " + anchor + ")",
              filter: "brightness(1.14) saturate(1.12)",
            },
            { clipPath: "circle(150% at " + anchor + ")", filter: "none" },
          ],
          {
            pseudoElement: "::view-transition-new(root)",
            duration: duration(0.56) * 1000,
            easing: "cubic-bezier(.25,.8,.2,1)",
            fill: "both",
          },
        );
      })
      .catch(() => {
        /* A subsequent transition can supersede this snapshot. */
      });
  };
}
