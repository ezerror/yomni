import { expect, it, vi } from "vitest";
import { PagePreparation } from "../src/page-preparation";

const flush = () => Promise.resolve();

it("waits for both the React commit and every nested loader", async () => {
  const ready = vi.fn();
  const page = new PagePreparation(ready, vi.fn());
  const outer = {},
    inner = {};
  page.update(outer, true);
  await flush();
  page.commit();
  await flush();
  expect(ready).not.toHaveBeenCalled();
  page.remove(outer);
  page.update(inner, true);
  await flush();
  expect(ready).not.toHaveBeenCalled();
  page.update(inner, false);
  await flush();
  expect(ready).toHaveBeenCalledOnce();
  page.commit();
  await flush();
  expect(ready).toHaveBeenCalledOnce();
});

it("does not promote abandoned pages or StrictMode's discarded setup", async () => {
  const ready = vi.fn();
  const page = new PagePreparation(ready, vi.fn());
  const task = {};
  page.update(task, true);
  page.commit();
  page.remove(task);
  page.detach();
  await flush();
  expect(ready).not.toHaveBeenCalled();
  page.update(task, true);
  page.commit();
  await flush();
  expect(ready).not.toHaveBeenCalled();
  page.update(task, false);
  page.detach();
  await flush();
  expect(ready).not.toHaveBeenCalled();
});

it("reports a rendering or loading failure instead of committing an empty page", async () => {
  const ready = vi.fn(),
    failed = vi.fn();
  const page = new PagePreparation(ready, failed);
  const error = new Error("module unavailable");
  page.commit();
  page.update({}, false, error);
  await flush();
  expect(failed).toHaveBeenCalledExactlyOnceWith(error);
  expect(ready).not.toHaveBeenCalled();
});

it("allows a genuinely empty contribution to commit without a delay", async () => {
  const ready = vi.fn();
  const page = new PagePreparation(ready, vi.fn());
  page.commit();
  await flush();
  expect(ready).toHaveBeenCalledOnce();
});
