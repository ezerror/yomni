import { useEffect, useRef, type ReactNode } from "react";

/** Adapted from the reference image-generation component: moving interactive dither field. */
function DitherField() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0,
      width = 0,
      height = 0;
    const pointer = { x: 0, y: 0, targetX: 0, targetY: 0, inside: false };
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      pointer.x = pointer.targetX = width / 2;
      pointer.y = pointer.targetY = height / 2;
    };
    const draw = (time: number) => {
      ctx.clearRect(0, 0, width, height);
      if (!pointer.inside) {
        pointer.targetX =
          width / 2 +
          (reduce.matches ? 0 : Math.sin(time / 1700) * width * 0.12);
        pointer.targetY =
          height / 2 +
          (reduce.matches ? 0 : Math.cos(time / 2100) * height * 0.1);
      }
      const follow = reduce.matches ? 1 : pointer.inside ? 0.16 : 0.045;
      pointer.x += (pointer.targetX - pointer.x) * follow;
      pointer.y += (pointer.targetY - pointer.y) * follow;
      ctx.fillStyle = getComputedStyle(canvas).color;
      const radius = Math.min(width, height) * 0.38;
      for (let y = 5; y < height; y += 10)
        for (let x = 5; x < width; x += 10) {
          const dx = x - pointer.x,
            dy = y - pointer.y,
            distance = Math.hypot(dx, dy);
          const p = Math.max(0, 1 - distance / radius),
            influence = p * p * (3 - 2 * p),
            displacement = influence * influence * 9;
          ctx.globalAlpha = 0.17 + influence * 0.72;
          ctx.beginPath();
          ctx.arc(
            x + (distance ? (dx / distance) * displacement : 0),
            y + (distance ? (dy / distance) * displacement : 0),
            0.65 + influence * 0.85,
            0,
            Math.PI * 2,
          );
          ctx.fill();
        }
      ctx.globalAlpha = 1;
      if (!reduce.matches) frame = requestAnimationFrame(draw);
    };
    const move = (event: PointerEvent) => {
      if (reduce.matches || event.pointerType === "touch") return;
      const rect = canvas.getBoundingClientRect();
      pointer.inside = true;
      pointer.targetX = event.clientX - rect.left;
      pointer.targetY = event.clientY - rect.top;
    };
    const leave = () => {
      pointer.inside = false;
    };
    const restart = () => {
      cancelAnimationFrame(frame);
      resize();
      draw(0);
    };
    const observer = new ResizeObserver(restart);
    observer.observe(canvas);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerleave", leave);
    reduce.addEventListener("change", restart);
    restart();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerleave", leave);
      reduce.removeEventListener("change", restart);
    };
  }, []);
  return (
    <canvas ref={ref} aria-hidden="true" className="image-generation-dither" />
  );
}

export function ImageGenerationFrame({
  status,
  prompt,
  size,
  zh,
  children,
}: {
  status: "generating" | "complete" | "error" | "interrupted";
  prompt?: string | undefined;
  size?: string | undefined;
  zh: boolean;
  children?: ReactNode;
}) {
  const active = status === "generating";
  const text = zh
    ? {
        generating: "正在生成图片",
        complete: "图片已生成",
        error: "图片生成失败",
        interrupted: "图片生成已中断",
      }[status]
    : {
        generating: "Generating image",
        complete: "Image ready",
        error: "Generation failed",
        interrupted: "Generation interrupted",
      }[status];
  const ratio =
    size === "1536x1024" ? "3 / 2" : size === "1024x1536" ? "2 / 3" : "1 / 1";
  return (
    <div
      className="image-generation-frame"
      data-slot="image-generation"
      data-state={status}
      aria-busy={active}
    >
      {(active || children) && (
        <div
          className="image-generation-media"
          style={active ? { aspectRatio: ratio } : undefined}
        >
          {children}
          {active && <DitherField />}
          {size && size !== "auto" && active && (
            <span className="image-generation-resolution">
              {size.replace("x", " × ")} · {zh ? "请求尺寸" : "Requested"}
            </span>
          )}
        </div>
      )}
      <div className="image-generation-status" role="status">
        <span
          className={active ? "image-generation-mark" : ""}
          aria-hidden="true"
        >
          {active ? "⠿" : status === "complete" ? "✓" : "!"}
        </span>
        {text}
      </div>
      {active && prompt && (
        <p className="image-generation-prompt" title={prompt}>
          “{prompt}”
        </p>
      )}
    </div>
  );
}
