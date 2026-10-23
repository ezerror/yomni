import { expect, test } from "vitest";
import { readPluginManifest } from "../../../modera/modera-app/core/packages/plugin-host/src/testing";
const manifest = readPluginManifest(new URL("../", import.meta.url));
import { activate } from "../src/index";

test("keeps review contributions without exposing Git tools to the model", async () => {
  expect(manifest.tools).toEqual([]);
  expect(manifest.extensions).toEqual([
    "pal.ui.panel",
    "pal.conversation.before-composer",
  ]);
  const contribution = await activate({
    storagePath: "unused",
    signal: new AbortController().signal,
  } as Parameters<typeof activate>[0]);
  expect(contribution?.tools ?? []).toEqual([]);
  expect(contribution?.runChanges).toBeDefined();
  expect(contribution?.ui?.map((item) => item.slot)).toEqual([
    "pal.ui.panel",
    "pal.conversation.before-composer",
  ]);
  const indicator = contribution?.ui?.find(
    (item) => item.id === "pal.git.indicator",
  );
  expect(indicator?.hostRenderer).toBe("indicator");
  expect(indicator?.beforeComposerLayout).toBe("floating");
  expect(indicator?.actions).toEqual(["open"]);
  expect(indicator?.commands).toBeUndefined();
});
