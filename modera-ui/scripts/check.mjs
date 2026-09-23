import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { UiProvider, Button, Input, Select, Switch } from "../dist/index.js";
import { SettingsPanel } from "../dist/settings.js";
import { TokenActivity } from "../dist/agent.js";
import { catalog } from "../dist/catalog.js";
assert.equal(new Set(catalog.map((item) => item.id)).size, catalog.length);
for (const file of await readdir("src")) if (/\.tsx?$/.test(file)) {
  const source = await readFile(`src/${file}`, "utf8");
  assert.ok(!/from\s+['"](?:electron|@modera\/(?:contracts|plugin-sdk|desktop)|.*modera-app)/.test(source), `host dependency: ${file}`);
}
const html = renderToString(createElement(UiProvider, null,
  createElement(Button, null, "Continue"),
  createElement(Input, { label: "Address" }),
  createElement(Select, { label: "Engine", value: "bing", onValueChange() {}, options: [{ value: "bing", label: "Bing" }] }),
  createElement(Switch, { label: "Proxy", checked: false, onCheckedChange() {} }),
  createElement(SettingsPanel, { title: "Settings" }, "Contents"),
  createElement(TokenActivity, { days: [], endDate: "2026-09-23" }),
));
for (const phrase of ["Continue", "Address", "Engine", "Settings", "Token 活动"]) assert.ok(html.includes(phrase), `missing SSR content: ${phrase}`);
assert.ok((await readFile("dist/styles.css", "utf8")).includes("@import"));
console.log(`PASS: ${catalog.length} catalog entries, independent exports, SSR render.`);
