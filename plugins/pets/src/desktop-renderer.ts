type Activity = "idle" | "running" | "waiting" | "failed" | "review";
type Tracking = {
  sampleMs: number;
  nearRadiusPx: number;
  relativeRadius: number;
  farAxisPx: number | null;
  idleReturnMs?: number;
  returnDurationMs?: number;
};

export function lookDirection(x: number, y: number): number {
  return ((Math.round(Math.atan2(x, -y) / (Math.PI / 8)) % 16) + 16) % 16;
}

export function activityRow(activity: Activity): number {
  return (
    { idle: 0, running: 7, waiting: 6, failed: 5, review: 8 }[activity] ?? 0
  );
}

export function frameDuration(row: number, frame: number): number {
  if (row === 0) return [280, 110, 110, 140, 140, 320][frame] * 6;
  const counts = [6, 8, 8, 4, 5, 8, 6, 6, 6];
  const normal = [0, 120, 120, 140, 140, 140, 150, 120, 150];
  const last = [0, 220, 220, 280, 280, 240, 260, 220, 280];
  return frame === counts[row] - 1 ? last[row] : (normal[row] ?? 140);
}

function startPet(
  direction: typeof lookDirection,
  rowForActivity: typeof activityRow,
  durationForFrame: typeof frameDuration,
) {
  interface Bridge {
    onData(
      listener: (
        data:
          | {
              activity?: Activity;
              name: string;
              version: 1 | 2 | 3;
              spritesheetDataUrl?: string;
              animationSet?: Record<
                string,
                { animatedSrc: string; stillSrc?: string }
              >;
              lookFrameSet?: string[];
              lookStillFrameSet?: string[];
              lookReturnFrameSet?: string[];
              tracking?: Tracking;
            }
          | { activity: Activity },
      ) => void,
    ): void;
    onPointer(listener: (point: { x: number; y: number }) => void): void;
    send(message: unknown): void;
    beginDrag(): void;
    endDrag(): void;
    setInteractive(interactive: boolean): void;
  }
  const bridge = (window as unknown as { yomniDesktop: Bridge }).yomniDesktop;
  const canvas = document.querySelector("canvas")!;
  const sprite = document.querySelector("img")!;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const counts = [6, 8, 8, 4, 5, 8, 6, 6, 6];
  let image: HTMLImageElement | undefined;
  let animationSet: Record<string, { animatedSrc: string; stillSrc?: string }> =
    {};
  let lookFrameSet: string[] = [];
  let lookStillFrameSet: string[] = [];
  let lookReturnFrameSet: string[] = [];
  let lastPointerMoveAt = 0;
  let lookIdleTimer: ReturnType<typeof setTimeout> | undefined;
  let lookReturnTimer: ReturnType<typeof setTimeout> | undefined;
  let tracking: Tracking = {
    sampleMs: 80,
    nearRadiusPx: 40,
    relativeRadius: 0.38,
    farAxisPx: 200,
  };
  let motion = "";
  let motionTimer: ReturnType<typeof setTimeout> | undefined;
  let introTimer: ReturnType<typeof setTimeout> | undefined;
  let intro = false;
  let interactionMotion: string | undefined;
  let lastSampleAt = 0;
  let version = 1,
    generation = 0,
    frame = 0,
    row = 0,
    deadline = 0;
  let activity: Activity = "idle";
  let pointer: { x: number; y: number } | undefined;
  let pressed: { id: number; x: number; y: number } | undefined;
  let dragged = false,
    interactive = false,
    temporary = false;
  let lastDragX = 0,
    nextClickRow = 3;
  let terminalTimer: ReturnType<typeof setTimeout> | undefined;
  let alpha: Uint8ClampedArray | undefined;
  const setMotion = (next: string) => {
    if (version !== 3) return;
    if (next.startsWith("return:") && lookReturnFrameSet.length === 16) {
      motion = next;
      sprite.src = lookReturnFrameSet[Number(next.slice(7))];
      return;
    }
    if (next.startsWith("look:") && lookFrameSet.length === 16) {
      const index = Number(next.slice(5));
      const src = reduced.matches
        ? (lookStillFrameSet[index] ?? lookFrameSet[index])
        : lookFrameSet[index];
      if (src && (motion !== next || sprite.src !== src)) {
        motion = next;
        sprite.src = src;
      }
      return;
    }
    const selected =
      animationSet[next] ??
      animationSet[
        next === "runningLeft" || next === "runningRight" ? "running" : "idle"
      ] ??
      animationSet.idle;
    const src = reduced.matches
      ? (selected?.stillSrc ??
        animationSet.idle?.stillSrc ??
        selected?.animatedSrc)
      : selected?.animatedSrc;
    if (src && (motion !== next || sprite.src !== src)) {
      motion = next;
      sprite.src = src;
    }
  };
  const cancelLookReturn = () => {
    clearTimeout(lookReturnTimer);
    lookReturnTimer = undefined;
  };
  const settleLook = () => {
    if (lookReturnTimer) return;
    if (
      !reduced.matches &&
      motion.startsWith("look:") &&
      lookReturnFrameSet.length === 16
    ) {
      setMotion(`return:${motion.slice(5)}`);
      lookReturnTimer = setTimeout(() => {
        lookReturnTimer = undefined;
        setMotion("idle");
      }, tracking.returnDurationMs ?? 996);
      return;
    }
    setMotion("idle");
  };
  const refreshMotion = () => {
    if (version !== 3 || !image) return;
    if (dragged || (pressed && dragged)) return;
    if (interactionMotion) {
      cancelLookReturn();
      setMotion(interactionMotion);
      return;
    }
    // Task activity must remain visible while the host keeps sampling the cursor.
    if (activity !== "idle") {
      cancelLookReturn();
      setMotion(activity);
      return;
    }
    if (pointer && hit(pointer)) {
      cancelLookReturn();
      setMotion(animationSet.jumping ? "jumping" : activity);
      return;
    }
    if (intro && activity === "idle") {
      setMotion("waving");
      return;
    }
    const freshPointer =
      !tracking.idleReturnMs ||
      Date.now() - lastPointerMoveAt < tracking.idleReturnMs;
    if (pointer && freshPointer && lookFrameSet.length === 16) {
      const rect = canvas.getBoundingClientRect();
      const x = pointer.x - rect.left - rect.width / 2;
      const y = pointer.y - rect.top - rect.height / 2;
      const near = Math.max(
        tracking.nearRadiusPx,
        Math.min(rect.width, rect.height) * tracking.relativeRadius,
      );
      if (
        Math.hypot(x, y) >= near &&
        (tracking.farAxisPx === null ||
          (Math.abs(x) <= tracking.farAxisPx &&
            Math.abs(y) <= tracking.farAxisPx))
      ) {
        cancelLookReturn();
        setMotion(`look:${direction(x, y)}`);
        return;
      }
    }
    settleLook();
  };
  const setInteractive = (value: boolean) => {
    if (interactive !== value) {
      interactive = value;
      bridge.setInteractive(value);
    }
  };
  const hit = (point: { x: number; y: number }) => {
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor(((point.x - rect.left) * canvas.width) / rect.width);
    const y = Math.floor(((point.y - rect.top) * canvas.height) / rect.height);
    return (
      x >= 0 &&
      x < canvas.width &&
      y >= 0 &&
      y < canvas.height &&
      !!alpha &&
      alpha[(y * canvas.width + x) * 4 + 3] > 24
    );
  };
  const paint = () => {
    context.clearRect(0, 0, 192, 208);
    if (image && version === 3) {
      const scale = Math.min(
        192 / image.naturalWidth,
        208 / image.naturalHeight,
      );
      const width = image.naturalWidth * scale,
        height = image.naturalHeight * scale;
      context.drawImage(
        image,
        (192 - width) / 2,
        (208 - height) / 2,
        width,
        height,
      );
    } else if (image)
      context.drawImage(
        image,
        frame * 192,
        row * 208,
        192,
        208,
        0,
        0,
        192,
        208,
      );
    alpha = context.getImageData(0, 0, 192, 208).data;
    if (pointer) setInteractive(!!pressed || hit(pointer));
  };
  const setRow = (value: number) => {
    if (row === value) return;
    row = value;
    frame = 0;
    deadline = 0;
    paint();
  };
  const updateLook = () => {
    if (!image || pressed || temporary || activity !== "idle") return;
    if (version === 3) {
      refreshMotion();
      return;
    }
    if (version !== 2 || !pointer) {
      setRow(0);
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const index = direction(
      pointer.x - rect.left - rect.width / 2,
      pointer.y - rect.top - rect.height / 2,
    );
    row = 9 + Math.floor(index / 8);
    frame = index % 8;
    paint();
  };
  const duration = () => durationForFrame(row, frame);
  const tick = (now: number) => {
    if (version === 3) {
      requestAnimationFrame(tick);
      return;
    }
    if (image && !document.hidden && row < 9 && !reduced.matches) {
      if (version === 3) {
        requestAnimationFrame(tick);
        return;
      }
      if (!deadline) deadline = now + duration();
      if (now >= deadline) {
        frame++;
        if (frame >= counts[row]) {
          frame = 0;
          if (temporary) {
            temporary = false;
            row = rowForActivity(activity);
            updateLook();
          }
        }
        deadline = now + duration();
        paint();
      }
    }
    requestAnimationFrame(tick);
  };
  const setActivity = (next: Activity) => {
    clearTimeout(terminalTimer);
    activity = next;
    temporary = false;
    if (version === 3) {
      clearTimeout(motionTimer);
      interactionMotion = undefined;
      if (next !== "idle") {
        intro = false;
        clearTimeout(introTimer);
      }
      refreshMotion();
      if (next === "failed" || next === "review")
        terminalTimer = setTimeout(() => {
          activity = "idle";
          refreshMotion();
        }, 6000);
      return;
    }
    if (!dragged) {
      row = rowForActivity(next);
      frame = 0;
      deadline = 0;
      paint();
      updateLook();
    }
    if (next === "failed" || next === "review") {
      const terminalRow = rowForActivity(next);
      const cycle = Array.from({ length: counts[terminalRow] }, (_, index) =>
        durationForFrame(terminalRow, index),
      ).reduce((sum, value) => sum + value, 0);
      terminalTimer = setTimeout(() => {
        activity = "idle";
        if (!dragged) {
          setRow(0);
          updateLook();
        }
      }, cycle * 3);
    }
  };
  bridge.onData((data) => {
    if (data.activity) setActivity(data.activity);
    if (!("version" in data)) return;
    const ticket = ++generation;
    if (data.version === 3) {
      if (!data.animationSet?.idle?.animatedSrc) {
        bridge.send({ type: "error", message: "Idle animation is missing." });
        return;
      }
      const next = new Image();
      next.onload = () => {
        if (ticket !== generation) return;
        image = next;
        version = 3;
        animationSet = data.animationSet!;
        lookFrameSet =
          data.lookFrameSet?.length === 16 ? data.lookFrameSet : [];
        lookStillFrameSet =
          data.lookStillFrameSet?.length === 16 ? data.lookStillFrameSet : [];
        lookReturnFrameSet =
          data.lookReturnFrameSet?.length === 16 ? data.lookReturnFrameSet : [];
        clearTimeout(lookIdleTimer);
        cancelLookReturn();
        tracking = data.tracking ?? {
          sampleMs: 80,
          nearRadiusPx: 40,
          relativeRadius: 0.38,
          farAxisPx: 200,
        };
        canvas.style.opacity = "0";
        sprite.hidden = false;
        sprite.setAttribute("aria-label", data.name);
        document.title = data.name;
        motion = "";
        clearTimeout(introTimer);
        intro =
          !!animationSet.waving && activity === "idle" && !reduced.matches;
        if (intro)
          introTimer = setTimeout(() => {
            intro = false;
            refreshMotion();
          }, 2600);
        paint();
        refreshMotion();
        bridge.send({ type: "ready" });
      };
      next.onerror = () => {
        if (ticket === generation)
          bridge.send({
            type: "error",
            message: "Idle animation could not be decoded.",
          });
      };
      next.src = data.animationSet.idle.animatedSrc;
      return;
    }
    sprite.hidden = true;
    canvas.style.opacity = "1";
    const next = new Image();
    next.onload = () => {
      if (ticket !== generation) return;
      if (
        next.naturalWidth !== 1536 ||
        next.naturalHeight !== (data.version === 2 ? 2288 : 1872)
      ) {
        bridge.send({
          type: "error",
          message: "Pet spritesheet dimensions do not match its version.",
        });
        return;
      }
      image = next;
      version = data.version;
      temporary = false;
      row = rowForActivity(activity);
      frame = 0;
      deadline = 0;
      canvas.setAttribute("aria-label", data.name);
      document.title = data.name;
      paint();
      updateLook();
      bridge.send({ type: "ready" });
    };
    next.onerror = () => {
      if (ticket === generation)
        bridge.send({
          type: "error",
          message: "Pet spritesheet could not be decoded.",
        });
    };
    next.src = data.spritesheetDataUrl!;
  });
  bridge.onPointer((point) => {
    const moved = !pointer || point.x !== pointer.x || point.y !== pointer.y;
    if (moved) {
      lastPointerMoveAt = Date.now();
      clearTimeout(lookIdleTimer);
      if (version === 3 && tracking.idleReturnMs)
        lookIdleTimer = setTimeout(
          () => refreshMotion(),
          tracking.idleReturnMs,
        );
    }
    pointer = point;
    setInteractive(!!pressed || hit(point));
    if (version === 3) {
      const now = Date.now();
      if (now - lastSampleAt >= tracking.sampleMs || motion === "") {
        lastSampleAt = now;
        refreshMotion();
      }
    } else updateLook();
  });
  const finishDrag = (id?: number, allowClick = false) => {
    if (!pressed || (id !== undefined && pressed.id !== id)) return;
    const wasDragged = dragged;
    pressed = undefined;
    dragged = false;
    bridge.endDrag();
    if (version === 3) {
      clearTimeout(motionTimer);
      if (
        allowClick &&
        !wasDragged &&
        activity === "idle" &&
        !reduced.matches
      ) {
        const next = nextClickRow === 3 ? "waving" : "jumping";
        nextClickRow = nextClickRow === 3 ? 4 : 3;
        if (animationSet[next]) {
          interactionMotion = next;
          setMotion(next);
          motionTimer = setTimeout(() => {
            interactionMotion = undefined;
            refreshMotion();
          }, 2200);
        } else refreshMotion();
      } else refreshMotion();
      setInteractive(!!pointer && hit(pointer));
      return;
    }
    if (allowClick && !wasDragged && activity === "idle" && !reduced.matches) {
      temporary = true;
      row = nextClickRow;
      nextClickRow = nextClickRow === 3 ? 4 : 3;
      frame = 0;
      deadline = 0;
      paint();
    } else {
      temporary = false;
      setRow(rowForActivity(activity));
      updateLook();
    }
    setInteractive(!!pointer && hit(pointer));
  };
  canvas.addEventListener("pointerdown", (event) => {
    if (
      event.button !== 0 ||
      pressed ||
      !hit({ x: event.clientX, y: event.clientY })
    )
      return;
    event.preventDefault();
    cancelLookReturn();
    pressed = { id: event.pointerId, x: event.screenX, y: event.screenY };
    lastDragX = event.screenX;
    dragged = false;
    setInteractive(true);
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!pressed || pressed.id !== event.pointerId) return;
    if (
      !dragged &&
      Math.hypot(event.screenX - pressed.x, event.screenY - pressed.y) > 4
    ) {
      dragged = true;
      temporary = false;
      bridge.beginDrag();
    }
    if (dragged && event.screenX !== lastDragX) {
      if (version === 3)
        setMotion(event.screenX > lastDragX ? "runningRight" : "runningLeft");
      else setRow(event.screenX > lastDragX ? 1 : 2);
    }
    lastDragX = event.screenX;
  });
  canvas.addEventListener("pointerup", (event) =>
    finishDrag(event.pointerId, true),
  );
  canvas.addEventListener("pointercancel", (event) =>
    finishDrag(event.pointerId),
  );
  canvas.addEventListener("lostpointercapture", (event) =>
    finishDrag(event.pointerId),
  );
  window.addEventListener("blur", () => finishDrag());
  window.addEventListener("beforeunload", () => {
    finishDrag();
    clearTimeout(terminalTimer);
    clearTimeout(introTimer);
    clearTimeout(motionTimer);
    clearTimeout(lookIdleTimer);
    cancelLookReturn();
    setInteractive(false);
  });
  canvas.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    finishDrag();
    bridge.send({ type: "hide" });
  });
  reduced.addEventListener("change", () => {
    if (version === 3) {
      cancelLookReturn();
      motion = "";
      refreshMotion();
      return;
    }
    temporary = false;
    row = rowForActivity(activity);
    frame = 0;
    deadline = 0;
    paint();
    updateLook();
  });
  document.addEventListener("visibilitychange", () => {
    deadline = 0;
  });
  requestAnimationFrame(tick);
}

export function desktopHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Desktop pet</title><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;user-select:none}body{display:grid;place-items:center}canvas{width:96px;height:104px;touch-action:none;cursor:grab;position:relative;z-index:1}canvas:active{cursor:grabbing}img{position:absolute;width:96px;height:104px;object-fit:contain;pointer-events:none}</style></head><body><img hidden alt=""><canvas width="192" height="208" role="img" aria-label="Desktop pet"></canvas><script>(${startPet.toString()})(${lookDirection.toString()},${activityRow.toString()},${frameDuration.toString()});</script></body></html>`;
}
