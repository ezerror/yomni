import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  activityRow,
  desktopHtml,
  frameDuration,
  lookDirection,
} from "../src/desktop-renderer.ts";

test("Codex animation timing holds final frames and slows idle", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((frame) => frameDuration(0, frame)),
    [1680, 660, 660, 840, 840, 1920],
  );
  const counts = [6, 8, 8, 4, 5, 8, 6, 6, 6];
  assert.deepEqual(
    counts
      .slice(1)
      .map((count, index) => [
        frameDuration(index + 1, 0),
        frameDuration(index + 1, count - 1),
      ]),
    [
      [120, 220],
      [120, 220],
      [140, 280],
      [140, 280],
      [140, 240],
      [150, 260],
      [120, 220],
      [150, 280],
    ],
  );
});

test("Codex v2 look directions start up and turn clockwise", () => {
  assert.equal(lookDirection(0, -10), 0);
  assert.equal(lookDirection(10, 0), 4);
  assert.equal(lookDirection(0, 10), 8);
  assert.equal(lookDirection(-10, 0), 12);
  assert.equal(lookDirection(-0.1, -10), 0);
});

test("task activity uses the Codex spritesheet rows", () => {
  assert.deepEqual(
    ["idle", "running", "waiting", "failed", "review"].map((state) =>
      activityRow(state as Parameters<typeof activityRow>[0]),
    ),
    [0, 7, 6, 5, 8],
  );
});

test("desktop document includes its own renderer without remote code", () => {
  const html = desktopHtml();
  assert.match(html, /yomniDesktop/);
  assert.match(html, /prefers-reduced-motion/);
  assert.doesNotMatch(html, /<script[^>]+src=/);
  const source = html.match(/<script>([\s\S]*)<\/script>/)?.[1];
  assert.ok(source);
  assert.doesNotThrow(() => new Function(source));
});

test("renderer acknowledges decoded images and reports invalid image dimensions", () => {
  const messages: { type: string }[] = [];
  let receiveData: (data: unknown) => void = () => {};
  let loaded: {
    naturalWidth: number;
    naturalHeight: number;
    onload: () => void;
    onerror: () => void;
  };
  class FakeImage {
    naturalWidth = 1536;
    naturalHeight = 2288;
    onload = () => {};
    onerror = () => {};
    constructor() {
      loaded = this;
    }
  }
  const canvas = {
    style: { opacity: "1" },
    getContext: () => ({
      clearRect() {},
      drawImage() {},
      getImageData: () => ({ data: new Uint8ClampedArray(192 * 208 * 4) }),
    }),
    setAttribute() {},
    addEventListener() {},
  };
  const sprite = { hidden: true, src: "", setAttribute() {} };
  runInNewContext(desktopHtml().match(/<script>([\s\S]*)<\/script>/)![1], {
    window: {
      yomniDesktop: {
        onData: (callback: typeof receiveData) => {
          receiveData = callback;
        },
        onPointer() {},
        send: (message: { type: string }) => messages.push(message),
      },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
    },
    document: {
      querySelector: (selector: string) =>
        selector === "img" ? sprite : canvas,
      addEventListener() {},
    },
    Image: FakeImage,
    requestAnimationFrame() {},
    setTimeout() {
      return 1;
    },
    clearTimeout() {},
  });
  receiveData({
    name: "Pet",
    version: 2,
    spritesheetDataUrl: "data:image/png;base64,test",
  });
  assert.equal(messages.length, 0);
  loaded!.onload();
  assert.equal(messages.at(-1)?.type, "ready");
  receiveData({
    name: "Wrong size",
    version: 1,
    spritesheetDataUrl: "data:image/png;base64,test",
  });
  loaded!.onload();
  assert.equal(messages.at(-1)?.type, "error");
  receiveData({
    name: "Broken",
    version: 2,
    spritesheetDataUrl: "data:image/png;base64,broken",
  });
  loaded!.onerror();
  assert.equal(messages.at(-1)?.type, "error");
  receiveData({
    name: "Animated",
    version: 3,
    animationSet: { idle: { animatedSrc: "data:image/webp;base64,idle" } },
  });
  loaded!.naturalWidth = 320;
  loaded!.naturalHeight = 320;
  loaded!.onload();
  assert.equal(messages.at(-1)?.type, "ready");
  assert.equal(sprite.src, "data:image/webp;base64,idle");
  assert.equal(sprite.hidden, false);
  receiveData({
    name: "Animated",
    version: 3,
    animationSet: {
      idle: { animatedSrc: "data:image/webp;base64,idle" },
      running: { animatedSrc: "data:image/webp;base64,running" },
    },
  });
  loaded!.naturalWidth = 320;
  loaded!.naturalHeight = 320;
  loaded!.onload();
  receiveData({ activity: "running" });
  assert.equal(sprite.src, "data:image/webp;base64,running");
  receiveData({ activity: "waiting" });
  assert.equal(sprite.src, "data:image/webp;base64,idle");
});

test("animated pet selects a 16-way look frame and restores task motion near the pet", () => {
  let receiveData: (data: any) => void = () => {};
  let receivePointer: (point: { x: number; y: number }) => void = () => {};
  let loaded: {
    onload: () => void;
    naturalWidth: number;
    naturalHeight: number;
  };
  class FakeImage {
    onload = () => {};
    onerror = () => {};
    naturalWidth = 320;
    naturalHeight = 320;
    constructor() {
      loaded = this;
    }
  }
  const sprite = { hidden: true, src: "", setAttribute() {} };
  const canvas = {
    style: { opacity: "1" },
    getBoundingClientRect: () => ({
      left: 48,
      top: 52,
      width: 96,
      height: 104,
    }),
    getContext: () => ({
      clearRect() {},
      drawImage() {},
      getImageData: () => ({ data: new Uint8ClampedArray(192 * 208 * 4) }),
    }),
    setAttribute() {},
    addEventListener() {},
  };
  runInNewContext(desktopHtml().match(/<script>([\s\S]*)<\/script>/)![1], {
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
      },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
    },
    document: {
      querySelector: (selector: string) =>
        selector === "img" ? sprite : canvas,
      addEventListener() {},
    },
    Image: FakeImage,
    requestAnimationFrame() {},
    setTimeout() {
      return 1;
    },
    clearTimeout() {},
  });
  receiveData({
    name: "Pet",
    version: 3,
    animationSet: {
      idle: { animatedSrc: "idle" },
      running: { animatedSrc: "running" },
    },
    lookFrameSet: Array.from({ length: 16 }, (_, index) => `look${index}`),
    tracking: {
      sampleMs: 16,
      nearRadiusPx: 24,
      relativeRadius: 0.1,
      farAxisPx: null,
    },
  });
  loaded!.onload();
  receivePointer({ x: 250, y: 104 });
  assert.equal(sprite.src, "look4");
  receivePointer({ x: 96, y: 104 });
  receiveData({ activity: "running" });
  assert.equal(sprite.src, "running");
  receivePointer({ x: 250, y: 104 });
  assert.equal(
    sprite.src,
    "running",
    "cursor tracking must not hide the active task animation",
  );
  receiveData({ activity: "idle" });
  assert.equal(
    sprite.src,
    "look4",
    "look tracking returns after the task finishes",
  );
});
