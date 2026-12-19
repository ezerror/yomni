import { afterEach, expect, it, vi } from "vitest";
import { observeVirtualTurn, resumeVirtualTurns } from "../ui/features/chat/virtual-turn-observer";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("does not schedule releases for unloaded history and cleans up delayed work on unmount", () => {
  vi.useFakeTimers();
  const callbacks: IntersectionObserverCallback[] = [];
  const disconnect = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { callbacks.push(callback); }
    observe() {}
    unobserve() {}
    disconnect = disconnect;
  });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect = disconnect;
  });
  const root = { closest: () => null } as unknown as Element;
  const visible = vi.fn();
  const rows = Array.from({ length: 1000 }, () => ({} as Element));
  const stops = rows.map((row, i) => observeVirtualTurn(row, root, visible, vi.fn(), i === 0));
  const outside = rows.map((target) => ({ target, isIntersecting: false }) as IntersectionObserverEntry);
  for (const callback of callbacks) callback(outside, {} as IntersectionObserver);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(250);
  expect(visible).toHaveBeenCalledExactlyOnceWith(false);
  const last = {} as Element;
  const unmount = observeVirtualTurn(last, root, visible, vi.fn(), true);
  for (const callback of callbacks)
    callback([{ target: last, isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver);
  expect(vi.getTimerCount()).toBe(1);
  for (const stop of stops) stop();
  unmount();
  expect(disconnect).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("resumes nearby history after a pane paints and cancels work when it is parked again", () => {
  const callbacks: IntersectionObserverCallback[] = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { callbacks.push(callback); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  let frame!: FrameRequestCallback;
  const request = vi.fn((callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  let active = false;
  const pane = { getAttribute: () => String(active), hasAttribute: () => false };
  const root = { closest: () => pane } as unknown as Element;
  const visible = vi.fn();
  const target = {} as Element;
  const stop = observeVirtualTurn(target, root, visible, vi.fn(), false);
  callbacks[1]!([{
    target,
    isIntersecting: true,
    boundingClientRect: { top: -500, bottom: -200 },
    rootBounds: { top: -1000, bottom: 1600 },
  } as IntersectionObserverEntry], {} as IntersectionObserver);
  expect(request).not.toHaveBeenCalled();
  active = true;
  resumeVirtualTurns(root);
  expect(request).toHaveBeenCalledOnce();
  active = false;
  frame(10);
  expect(visible).not.toHaveBeenCalled();
  active = true;
  resumeVirtualTurns(root);
  frame(20);
  expect(visible).toHaveBeenCalledExactlyOnceWith(true);
  stop();
});

it("retains initial turns during a slow hidden mount before geometry is available", () => {
  vi.useFakeTimers();
  const callbacks: IntersectionObserverCallback[] = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { callbacks.push(callback); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  let resize!: ResizeObserverCallback;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  let active = false;
  const pane = { getAttribute: () => String(active), hasAttribute: () => false };
  let covered = false;
  const root = { closest: (selector: string) =>
    selector === "[hidden]" && !covered ? null : pane } as unknown as Element;
  const target = {} as Element;
  const show = vi.fn();
  const height = vi.fn();
  const stop = observeVirtualTurn(target, root, show, height, true);
  const outside = () => {
    for (const callback of callbacks)
      callback([{ target, isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver);
    vi.advanceTimersByTime(350);
  };
  const measure = (blockSize: number) => resize(
    [{ target, borderBoxSize: [{ blockSize }] } as unknown as ResizeObserverEntry],
    {} as ResizeObserver,
  );
  measure(0);
  outside();
  expect(height).not.toHaveBeenCalled();
  expect(show).not.toHaveBeenCalled();
  active = true;
  measure(450);
  covered = true;
  measure(0);
  outside();
  expect(height).toHaveBeenCalledExactlyOnceWith(450);
  expect(show).not.toHaveBeenCalled();
  covered = false;
  outside();
  expect(show).toHaveBeenCalledExactlyOnceWith(false);
  stop();
});
