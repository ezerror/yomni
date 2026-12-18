"use client";
import { sweepPage } from "./liquid-glass/glass-sweep.js";
import { flushSync } from "react-dom";
import { useId, useRef, useLayoutEffect } from "react";
import { useUiMotion, useUi } from "./provider.js";
function SettingsRibbon({
  seed,
  live,
  className,
}: {
  seed: number;
  live: boolean;
  className: string;
}) {
  const { reduced, speed, intensity } = useUiMotion();
  const ref = useRef<SVGGElement>(null);
  const uid = "s" + useId().replaceAll(":", "");
  useLayoutEffect(() => {
    const el = ref.current!;
    const animate = !reduced && live && intensity > 0;
    let frame = 0,
      last = -40,
      phase = 0;
    function draw(t: number) {
      if (animate) frame = requestAnimationFrame(draw);
      if (t - last < 40) return;
      phase +=
        Math.min(60, t - last) *
        0.00064 *
        (speed === 0.5 ? 0.6 : speed === 2 ? 1.55 : speed);
      last = t;
      const angle = phase + seed * 0.82;
      for (let i = 0; i < 32; i++) {
        const p = i / 31,
          v = (p - 0.5) * 2;
        let d = "";
        for (let j = 0; j <= 80; j++) {
          const u = j / 80,
            x = u * 640,
            y =
              71 +
              v * 11 +
              Math.sin(6.2 * u + angle + 0.9 * v) * 19 +
              Math.cos(10 * u + 1.4 * v - angle * 0.47) * 10 +
              Math.sin(3.8 * u + angle * 0.72 + v * 1.7) * 16 +
              Math.sin(u * 15 + angle + 0.8 * v) * 4;
          d += (j ? "L" : "M") + x + " " + y.toFixed(1);
        }
        el.children[i]!.setAttribute("d", d);
      }
    }
    draw(0);
    const observer =
      animate && typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([entry]) => {
            cancelAnimationFrame(frame);
            if (entry?.isIntersecting) frame = requestAnimationFrame(draw);
          })
        : undefined;
    observer?.observe(el.ownerSVGElement!);
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [reduced, live, speed, seed, intensity]);
  return (
    <svg
      className={"yomni-tide yomni-ribbon " + className}
      viewBox="0 0 640 144"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={uid}>
          <stop
            stopColor="var(--studio-a,var(--yomni-accent))"
            stopOpacity=".05"
          />
          <stop offset=".36" stopColor="var(--studio-a,var(--yomni-accent))" />
          <stop offset=".72" stopColor="var(--studio-b,#e988b1)" />
          <stop
            offset="1"
            stopColor="var(--studio-a,var(--yomni-accent))"
            stopOpacity=".34"
          />
        </linearGradient>
      </defs>
      <g ref={ref} stroke={"url(#" + uid + ")"} fill="none" strokeWidth=".86">
        {Array.from({ length: 32 }, (_, i) => (
          <path
            key={i}
            opacity={0.12 + 0.8 * Math.sin(((i + 3) / 38) * Math.PI) ** 2}
          />
        ))}
      </g>
    </svg>
  );
}
export function Tide({
  seed = 0,
  live: requested = false,
  ribbon = false,
  duotone = false,
  className = "",
}: {
  seed?: number;
  live?: boolean;
  ribbon?: boolean;
  duotone?: boolean;
  className?: string;
}) {
  const { appearance } = useUi();
  const live = requested && appearance.waveMotion !== false;
  return ribbon ? (
    <SettingsRibbon {...{ live, seed, className }} />
  ) : (
    <WorkspaceTide {...{ live, duotone, className }} />
  );
}
function WorkspaceTide({
  duotone,
  live,
  className,
}: {
  live: boolean;
  duotone: boolean;
  className: string;
}) {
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
    const points = Array.from({ length: 105 }, (_, index) => {
      const r = index / 104;
      return {
        r,
        prefix: (index ? "L" : "M") + (r * 600).toFixed(1) + " ",
        amplitude: Math.sin(r * Math.PI) * intensity,
      };
    });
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
        live && !reduced && intensity > 0
          ? elapsed * speed * (duotone ? 0.00074 : 0.00065)
          : 0;
      for (let i = 0; i < paths.length; i++) {
        const a = i / (paths.length - 1),
          f = a * 2 - 1;
        let d = "";
        for (const { r, prefix, amplitude } of points) {
          const y =
            78 +
            f * 15 +
            amplitude *
              (32 * Math.sin(6.9 * r + 0.9 + f * 1.35 + u) +
                17 * Math.cos(11.2 * r - 1.1 + f * 0.72 - u * 0.66) +
                7 * Math.sin(14 * r + f * 1.3 + mx * 2.8) +
                my * 15 * Math.cos(7 * r + f * 2));
          d += prefix + y.toFixed(1);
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
  }, [live, reduced, speed, intensity, duotone]);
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
              "color-mix(in srgb,var(--decision-accent,var(--yomni-accent)) " +
              (duotone ? 100 - j * 3.85 : 78 - j * 2.65) +
              (duotone
                ? "%,color-mix(in srgb,var(--yomni-danger) 50%,var(--yomni-ink)))"
                : "%,var(--yomni-ink))"),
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
