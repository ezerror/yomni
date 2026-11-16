import { expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ResourceLifetime } from "../../../packages/plugin-host/src/resource-lifetime";
import { readPluginManifest } from "@yomni/plugin-host/testing";
const manifest = readPluginManifest(new URL("..", import.meta.url));
import { activate } from "../src/index";

test("keeps review contributions without exposing Git tools to the model", async () => {
  expect(manifest.tools).toEqual([]);
  expect(manifest.extensions).toEqual([
    "yomni.ui.panel",
    "yomni.conversation.before-composer",
  ]);
  const storage = await mkdtemp(join(tmpdir(), "git-provider-"));
  const lifetime = new ResourceLifetime();
  try {
    const contribution = await activate({
      pluginId: manifest.id,
      storagePath: storage,
      signal: lifetime.signal,
      lifetime,
      grantedPermissions: new Set(manifest.permissions),
      withCallPolicy: (_policy, operation) => operation(),
      catalog: { list: () => [], changes: async function* () {} },
    } as Parameters<typeof activate>[0]);
    expect(contribution?.tools ?? []).toEqual([]);
    expect(contribution?.runChanges).toBeUndefined();
    const changes = Object.values(contribution.services ?? {}).find(
      (service) => service.contract === "yomni.agent-support.change-provider",
    );
    expect(changes).toBeDefined();
    expect(Object.keys(changes!.methods)).toEqual([
      "begin",
      "finish",
      "dispose",
    ]);
    expect(contribution?.ui?.map((item) => item.slot)).toEqual([
      "yomni.ui.panel",
      "yomni.conversation.before-composer",
    ]);
    const indicator = contribution?.ui?.find(
      (item) => item.id === "yomni.git.indicator",
    );
    expect(indicator?.hostRenderer).toBe("indicator");
    expect(indicator?.beforeComposerLayout).toBe("floating");
    expect(indicator?.actions).toEqual(["open"]);
    expect(indicator?.commands).toBeUndefined();
  } finally {
    await lifetime.dispose();
    await rm(storage, { recursive: true, force: true });
  }
});
