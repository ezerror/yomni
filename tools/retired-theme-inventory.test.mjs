import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

test("retired experimental themes are absent from every shipped inventory", () => {
  const core = new URL("../modera-app/core/", import.meta.url);
  const json = (file) => JSON.parse(readFileSync(new URL(file, core), "utf8"));
  const official = json("config/official-plugins.json").plugins;
  const bundled = json("plugin-packages/lock.json").plugins;
  const market = json("market-source.json").repositories;
  const packages = readdirSync(new URL("plugin-packages/", core));
  for (const name of ["genshin-theme", "starlight-theme"]) {
    const id = `modera.${name}`;
    assert.ok(!official.some((plugin) => plugin.id === id));
    assert.ok(!bundled.some((plugin) => plugin.id === id));
    assert.ok(!market.includes(`modera-ai/plugin-${name}`));
    assert.ok(!packages.some((file) => file.startsWith(`${id}-`)));
  }
});
