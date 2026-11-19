import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { desktopHtml } from "../src/desktop-renderer.ts";

test("16-way gaze settles through the matching return clip, resumes on movement and yields to tasks", () => {
  let now = 10000;
  let serial = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  let receiveData: (data: any) => void = () => {};
  let receivePointer: (point: { x: number; y: number }) => void = () => {};
  let loaded: { onload(): void };
  let unload = () => {};
  const handlers = new Map<string, (event: any) => void>();
  class FakeImage {
    naturalWidth = 512;
    naturalHeight = 512;
    onload = () => {};
    onerror = () => {};
    constructor() {
      loaded = this;
    }
  }
  const sprite = { src: "", hidden: true, setAttribute() {} };
  const canvas = {
    width: 192,
    height: 208,
    style: {},
    getBoundingClientRect: () => ({
      left: 48,
      top: 52,
      width: 96,
      height: 104,
    }),
    getContext: () => ({
      clearRect() {},
      drawImage() {},
      getImageData: () => ({
        data: new Uint8ClampedArray(192 * 208 * 4).fill(255),
      }),
    }),
    setAttribute() {},
    addEventListener(event: string, fn: (event: any) => void) {
      handlers.set(event, fn);
    },
    setPointerCapture() {},
  };
  const advance = (duration: number) => {
    const until = now + duration;
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > until) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].callback();
    }
    now = until;
  };
  runInNewContext(desktopHtml().match(/<script>([\s\S]*)<\/script>/)![1], {
    Date: { now: () => now },
    window: {
      yomniDesktop: {
        onData: (fn: typeof receiveData) => {
          receiveData = fn;
        },
        onPointer: (fn: typeof receivePointer) => {
          receivePointer = fn;
        },
        send() {},
        setInteractive() {},
        beginDrag() {},
        endDrag() {},
      },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener: (event: string, fn: () => void) => {
        if (event === "beforeunload") unload = fn;
      },
    },
    document: {
      querySelector: (selector: string) =>
        selector === "img" ? sprite : canvas,
      addEventListener() {},
    },
    Image: FakeImage,
    requestAnimationFrame() {},
    setTimeout(callback: () => void, duration: number) {
      const id = ++serial;
      timers.set(id, { at: now + duration, callback });
      return id;
    },
    clearTimeout(id: number) {
      timers.delete(id);
    },
  });
  receiveData({
    name: "Any pet",
    version: 3,
    animationSet: {
      idle: { animatedSrc: "front" },
      running: { animatedSrc: "work" },
      runningLeft: { animatedSrc: "run-left" },
      runningRight: { animatedSrc: "run-right" },
    },
    lookFrameSet: Array.from({ length: 16 }, (_, i) => `look${i}`),
    lookReturnFrameSet: Array.from({ length: 16 }, (_, i) => `return${i}`),
    tracking: {
      sampleMs: 16,
      nearRadiusPx: 24,
      relativeRadius: 0.1,
      farAxisPx: 240,
      idleReturnMs: 1800,
      returnDurationMs: 996,
    },
  });
  loaded!.onload();
  assert.equal(sprite.src, "front");
  for (let i = 0; i < 16; i++) {
    advance(100);
    receivePointer({
      x: 96 + 120 * Math.sin((i * Math.PI) / 8),
      y: 104 - 120 * Math.cos((i * Math.PI) / 8),
    });
    assert.equal(sprite.src, `look${i}`);
  }
  advance(1000);
  receivePointer({
    x: 96 + 120 * Math.sin((15 * Math.PI) / 8),
    y: 104 - 120 * Math.cos((15 * Math.PI) / 8),
  });
  advance(799);
  assert.equal(
    sprite.src,
    "look15",
    "unchanged pointer sampling must not restart gaze expiry",
  );
  advance(1);
  assert.equal(sprite.src, "return15");
  advance(995);
  assert.equal(sprite.src, "return15");
  advance(1);
  assert.equal(sprite.src, "front");
  receivePointer({ x: 216, y: 104 });
  assert.equal(sprite.src, "look4");
  advance(1800);
  assert.equal(sprite.src, "return4");
  receivePointer({ x: -24, y: 104 });
  assert.equal(
    sprite.src,
    "look12",
    "new movement interrupts a return immediately",
  );
  advance(1000);
  assert.equal(
    sprite.src,
    "look12",
    "cancelled return must not later overwrite the gaze",
  );
  receiveData({ activity: "running" });
  advance(3000);
  assert.equal(
    sprite.src,
    "work",
    "gaze expiry must not replace task activity",
  );
  receiveData({ activity: "idle" });
  assert.equal(
    sprite.src,
    "front",
    "task completion must not revive a stale pointer",
  );
  receivePointer({ x: 216, y: 104 });
  advance(20);
  receivePointer({ x: 700, y: 700 });
  assert.equal(
    sprite.src,
    "return4",
    "leaving the tracking region also returns naturally",
  );
  advance(996);
  assert.equal(sprite.src, "front");
  receivePointer({ x: 216, y: 104 });
  advance(1800);
  assert.equal(sprite.src, "return4");
  handlers.get("pointerdown")!({
    button: 0,
    pointerId: 1,
    clientX: 96,
    clientY: 104,
    screenX: 100,
    screenY: 100,
    preventDefault() {},
  });
  handlers.get("pointermove")!({ pointerId: 1, screenX: 110, screenY: 100 });
  assert.equal(sprite.src, "run-right");
  advance(1100);
  assert.equal(
    sprite.src,
    "run-right",
    "a cancelled return must not overwrite a drag animation",
  );
  handlers.get("pointermove")!({ pointerId: 1, screenX: 90, screenY: 100 });
  assert.equal(sprite.src, "run-left");
  handlers.get("pointerup")!({ pointerId: 1 });
  unload();
  assert.equal(timers.size, 0);
});
