import { expect, it, vi } from "vitest";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import type { PluginUiChange } from "@yomni/contracts";
import { observeSlotDeclarations } from "../src/slot-declarations";

const watch = vi.hoisted(() => vi.fn());
vi.mock("@yomni/plugin-sdk/application-clients", async original => ({
  ...await original<typeof import("@yomni/plugin-sdk/application-clients")>(),
  observePluginChanges: watch,
}));

it("shares a declaration listener only inside the same platform and releases the last subscription", async () => {
  const stop = vi.fn();
  watch.mockReturnValue(stop);
  const platform = {} as ApplicationPlatform;
  const a = vi.fn(), b = vi.fn(), other = vi.fn();
  const offA = observeSlotDeclarations(platform, a);
  const offB = observeSlotDeclarations(platform, b);
  const offOther = observeSlotDeclarations({} as ApplicationPlatform, other);
  expect(watch).toHaveBeenCalledTimes(2);
  const change = watch.mock.calls[0]![0] as (event: PluginUiChange) => void;
  change({ kind: "content" });
  change({ kind: "connections" });
  await Promise.resolve();
  expect(a).not.toHaveBeenCalled();
  change({ kind: "content", codeChanged: true });
  change({});
  await Promise.resolve();
  expect(a).toHaveBeenCalledOnce();
  offA();
  expect(stop).not.toHaveBeenCalled();
  change({});
  await Promise.resolve();
  expect(a).toHaveBeenCalledOnce();
  expect(b).toHaveBeenCalledTimes(2);
  expect(other).not.toHaveBeenCalled();
  change({});
  offB();
  await Promise.resolve();
  expect(b).toHaveBeenCalledTimes(2);
  offB();
  offOther();
  expect(stop).toHaveBeenCalledTimes(2);
});
