import { afterEach, expect, it, vi } from "vitest";
import { settingsAction } from "../../../packages/plugin-sdk/src/settings";
import { yomni } from "../../../packages/plugin-sdk/src/frontend-yomni";

afterEach(() => vi.unstubAllGlobals());

it("resolves the actual page bridge lazily without a client or chosen identity", async () => {
  expect(() => yomni.toast).toThrow("not ready");
  const show = vi.fn().mockResolvedValue({ close: vi.fn() });
  vi.stubGlobal("yomniPlugin", {
    toast: { show },
    command: { execute: vi.fn() },
  });
  await yomni.toast.show({ text: "ready" });
  expect(show).toHaveBeenCalledWith({ text: "ready" });
  expect(Reflect.get(yomni, "localData")).toBeUndefined();
});

it("does not retain another page bridge or permit replacing the API", async () => {
  const old = vi.fn();
  vi.stubGlobal("yomniPlugin", { command: { execute: old } });
  const current = vi.fn().mockResolvedValue("current");
  vi.stubGlobal("yomniPlugin", { command: { execute: current } });
  await expect(yomni.command.execute("example.command", {})).resolves.toBe(
    "current",
  );
  expect(old).not.toHaveBeenCalled();
  expect(() => Reflect.set(yomni, "command", {})).toThrow("read-only");
});

it("serializes settings commands with structured inputs through the current command bridge", async () => {
  const events: string[] = [];
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const execute = vi.fn(async (id: string, input: unknown) => {
    events.push(id);
    if (id === "example.first") await waiting;
    return input;
  });
  vi.stubGlobal("yomniPlugin", { command: { execute } });
  const first = settingsAction("example.first", { text: "a\nb" });
  const second = settingsAction("example.second");
  await vi.waitFor(() => expect(events).toEqual(["example.first"]));
  release();
  await expect(first).resolves.toEqual({ text: "a\nb" });
  await expect(second).resolves.toEqual({});
  expect(events).toEqual(["example.first", "example.second"]);
  expect(execute).toHaveBeenNthCalledWith(1, "example.first", { text: "a\nb" });
});
