import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { readPluginManifest } from "@anypal/plugin-host/testing";
it("ships eleven resident defaults in public producer declarations without a host tool table", async () => {
  const names = [
    "filesystem",
    "search",
    "terminal",
    "interaction",
    "todo",
    "websearch",
  ];
  const manifests = names.map((name) =>
    readPluginManifest(
      fileURLToPath(new URL(`../../../plugins/${name}`, import.meta.url)),
    ),
  );
  expect(
    manifests
      .flatMap((manifest) => manifest.tools ?? [])
      .filter((tool) => tool.loadingMode === "resident"),
  ).toHaveLength(11);
  const defaults = parse(
    await readFile(new URL("../config/default.yml", import.meta.url), "utf8"),
  );
  expect(defaults.profiles.default.tools).toBeUndefined();
});
