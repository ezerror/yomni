import { afterEach, expect, it, vi } from "vitest";
import { pal } from "../packages/plugin-sdk/src/frontend-pal";

afterEach(() => vi.unstubAllGlobals());

it("resolves the actual page bridge lazily without a client or chosen identity", async () => {
  expect(() => pal.toast).toThrow("not ready");
  const show = vi.fn().mockResolvedValue({ close: vi.fn() });
  vi.stubGlobal("palPlugin", {
    toast: { show },
    command: { execute: vi.fn() },
  });
  await pal.toast.show({ text: "ready" });
  expect(show).toHaveBeenCalledWith({ text: "ready" });
  expect(Reflect.get(pal, "localData")).toBeUndefined();
});

it("does not retain another page bridge or permit replacing the API", async () => {
  const old = vi.fn();
  vi.stubGlobal("palPlugin", { command: { execute: old } });
  const current = vi.fn().mockResolvedValue("current");
  vi.stubGlobal("palPlugin", { command: { execute: current } });
  await expect(pal.command.execute("example.command", {})).resolves.toBe(
    "current",
  );
  expect(old).not.toHaveBeenCalled();
  expect(() => Reflect.set(pal, "command", {})).toThrow("read-only");
});
