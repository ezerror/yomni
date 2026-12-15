import { afterEach, expect, it, vi } from "vitest";
import { observeVirtualTurn } from "../ui/features/chat/virtual-turn-observer";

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
