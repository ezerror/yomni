import { it, expect, vi } from "vitest";
import type { Browser, Page } from "puppeteer-core";
import { BrowserDriver } from "../../../packages/plugin-sdk/src/browser/driver";
it("reuses one launch, isolates each operation and replaces a changed executable", async () => {
  let contexts = 0;
  const close = vi.fn(async () => {});
  const launch = vi.fn(
    async () =>
      ({
        connected: true,
        close,
        createBrowserContext: async () => {
          contexts++;
          return {
            close: async () => {},
            newPage: async () => ({
              setDefaultTimeout: vi.fn(),
              setDefaultNavigationTimeout: vi.fn(),
              setJavaScriptEnabled: async () => {},
              setRequestInterception: async () => {},
              on: () => {},
            }),
          };
        },
      }) as unknown as Browser,
  );
  const driver = new BrowserDriver(launch, async (path) => path);
  try {
    const signal = new AbortController().signal;
    await Promise.all(
      [1, 2, 3].map((n) => driver.withPage("one", signal, async () => n)),
    );
    expect(launch).toHaveBeenCalledTimes(1);
    expect(contexts).toBe(3);
    await driver.withPage("two", signal, async () => true);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    await driver.close();
  }
  expect(close).toHaveBeenCalledTimes(2);
});
it("admits queues beyond eight, returns queued cancellation promptly and skips cancelled work", async () => {
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    release = resolve;
  });
  const close = vi.fn(async () => {});
  const page = {
    setDefaultTimeout: vi.fn(),
    setDefaultNavigationTimeout: vi.fn(),
    setJavaScriptEnabled: async () => {},
    setRequestInterception: async () => {},
    on: () => {},
  } as unknown as Page;
  const driver = new BrowserDriver(
    async () =>
      ({
        connected: true,
        close,
        createBrowserContext: async () => ({
          close,
          newPage: async () => page,
        }),
      }) as unknown as Browser,
    async (path) => path,
  );
  const active = driver.withPage(
    "one",
    new AbortController().signal,
    async () => started,
  );
  const controller = new AbortController();
  const task = vi.fn(async () => true);
  const queued = Array.from({ length: 20 }, () =>
    driver.withPage("one", controller.signal, task),
  );
  controller.abort(new Error("cancelled"));
  expect(
    (await Promise.allSettled(queued)).every(
      (result) => result.status === "rejected",
    ),
  ).toBe(true);
  release();
  await active;
  await driver.close();
  expect(task).not.toHaveBeenCalled();
  expect(page.setDefaultTimeout).toHaveBeenCalledWith(0);
  expect(page.setDefaultNavigationTimeout).toHaveBeenCalledWith(0);
});
