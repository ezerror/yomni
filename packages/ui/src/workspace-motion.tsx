"use client";
import { sweepPage } from "./liquid-glass/glass-sweep.js";
import { flushSync } from "react-dom";
import { useId, useRef, useLayoutEffect } from "react";
import { useUiMotion, useUi } from "./provider.js";
export function Tide({
  live: requested = false,
  ribbon = false,
  className = "",
}: {
  live?: boolean;
  ribbon?: boolean;
  className?: string;
}) {
  const id = "wave" + useId().replaceAll(":", "");
  const { appearance } = useUi();
  const live = requested && appearance.waveMotion !== false;
  const { reduced, speed, intensity } = useUiMotion(),
    ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    let el = ref.current!,
      box = el.parentElement!,
      paths = [...el.querySelectorAll("path")],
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
          if (ribbon)
            y =
              75 +
              f * 11 +
              intensity *
                (Math.sin(6.2 * r + u + 0.9 * f) * 19 +
                  Math.cos(10 * r + 1.4 * f - u * 0.47) * 10 +
                  Math.sin(3.8 * r + u * 0.72 + f * 1.7) * 16 +
                  Math.sin(r * 15 + u + 0.8 * f) * 4);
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
  }, [live, reduced, speed, intensity, ribbon]);
  return (
    <svg
      ref={ref}
      className={"yomni-tide " + (ribbon ? "yomni-ribbon " : "") + className}
      viewBox="0 0 600 150"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {ribbon && (
        <defs>
          <linearGradient id={id}>
            <stop
              stopColor="var(--ribbon-from,var(--yomni-accent))"
              stopOpacity=".18"
            />
            <stop
              offset=".34"
              stopColor="var(--ribbon-from,var(--yomni-accent))"
            />
            <stop
              offset=".75"
              stopColor="var(--ribbon-to,var(--yomni-accent))"
            />
            <stop
              offset="1"
              stopColor="var(--ribbon-from,var(--yomni-accent))"
              stopOpacity=".4"
            />
          </linearGradient>
        </defs>
      )}
      {Array.from({ length: 24 }, (_, j) => (
        <path
          key={j}
          style={{
            stroke: ribbon
              ? "url(#" + id + ")"
              : "color-mix(in srgb,var(--yomni-accent) " +
                (78 - j * 2.65) +
                "%,var(--yomni-ink))",
            opacity: 1 - Math.abs(j - 12) * 0.04,
          }}
        />
      ))}
    </svg>
  );
}

/** Only explicit theme changes run the full-screen transition. */
export function useThemeSweep() {
  const { reduced } = useUiMotion();
  return (apply: () => void) => {
    if (reduced || document.hidden || !document.startViewTransition) {
      apply();
      return;
    }
    const box = document.activeElement?.getBoundingClientRect();
    const at =
      box?.width && box.width < innerWidth * 0.8
        ? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        : { x: innerWidth * 0.78, y: innerHeight * 0.14 };
    let changed = false;
    const change = () => {
      if (!changed) {
        changed = true;
        flushSync(apply);
      }
    };
    try {
      if (
        !sweepPage({
          at,
          from: "center",
          work: Promise.resolve(),
          change,
          colors: ["#225264", "#30939a", "#81d8d2", "#b4c8ff"],
        })
      )
        change();
    } catch (error) {
      if (changed) throw error;
      change();
    }
  };
}
