import { expect, it, vi } from "vitest";
import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { loadRenderer } from "../src/features/plugin-ui/HostToolRenderer";

vi.mock("@yomni/ui/plugin-module", () => ({
  loadPluginComponent: async (text: string, _: unknown, platform: ApplicationPlatform) =>
    () => ({ text, platform }),
}));
vi.mock("../src/features/panels/PreviewLink", () => ({ ToolResultLink: () => null }));
vi.mock("../src/features/plugin-ui/PluginUiProvider", () => ({}));

it("shares panel source without sharing ports and retries failed source reads", async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("bundle");
  const port = () => ({ services: {}, ui: { hostRenderer: read } }) as unknown as ApplicationPlatform;
  const first = port(), second = port();
  const scope = { revisions: {}, owner: "fixture", account: "one" };
  const load = (platform: ApplicationPlatform, project = "p", binding = scope) =>
    loadRenderer("panel", project, 0, platform, binding);
  await expect(load(first)).rejects.toThrow("offline");
  const [a, b] = await Promise.all([load(first), load(second)]);
  expect(read).toHaveBeenCalledTimes(2);
  expect((a as unknown as () => { platform: unknown })().platform).toBe(first);
  expect((b as unknown as () => { platform: unknown })().platform).toBe(second);
  await load(port(), "other");
  await load(port(), "p", { ...scope, account: "other" });
  await load(port(), "p", { ...scope, revisions: {} });
  await load(port(), "p", { ...scope, owner: "other" });
  expect(read).toHaveBeenCalledTimes(6);
});
