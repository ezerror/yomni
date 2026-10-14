import { expect, it, vi } from "vitest";
import { newlyInstalledPlugins } from "../apps/desktop/src/renderer/src/features/settings/plugins/plugin-install-result";

const snapshot = (...ids: string[]) => ({
  plugins: ids.map((id) => ({ manifest: { id } })),
  errors: [],
});

it("identifies the imported plugin while preserving existing installations", async () => {
  const install = vi.fn(async () => {});
  const list = vi
    .fn()
    .mockResolvedValueOnce(snapshot("existing"))
    .mockResolvedValueOnce(snapshot("existing", "new"));
  expect(await newlyInstalledPlugins(install, list)).toEqual(["new"]);
  expect(install).toHaveBeenCalledOnce();
});

it("does not prompt after cancelling import or replacing an existing package", async () => {
  const list = vi.fn(async () => snapshot("existing"));
  expect(await newlyInstalledPlugins(async () => {}, list)).toEqual([]);
});

it("propagates installation failure without treating it as success", async () => {
  const list = vi.fn(async () => snapshot());
  await expect(
    newlyInstalledPlugins(async () => {
      throw new Error("Invalid package");
    }, list),
  ).rejects.toThrow("Invalid package");
  expect(list).toHaveBeenCalledOnce();
});
