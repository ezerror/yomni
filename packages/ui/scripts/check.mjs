import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createElement, Fragment } from "react";
import { renderToString } from "react-dom/server";
import { AgentTerminal } from "../dist/agent-terminal.js";
for (const locale of ["zh", "en"]) {
  const terminal = renderToString(createElement(AgentTerminal, { locale, data: {
    command: "echo hello", output: "hello", status: "completed", exitCode: 0,
    unavailable: true, logTruncated: true, logPath: "/private/terminal.log",
    log: { path: "/private/terminal.log", open: true, output: "hidden log output", hasMore: true },
  } }));
  assert.ok(terminal.includes("echo hello") && terminal.includes("hello"));
  for (const hidden of ["/private/terminal.log", "hidden log output", "查看日志", "View log", "后台任务已不可用", "Background task unavailable", "4 MiB"]) {
    assert.ok(!terminal.includes(hidden), `terminal result must hide log metadata: ${hidden}`);
  }
}
import { UiProvider, useUi, Button, Input, Select, Switch, Tooltip } from "../dist/index.js";
assert.ok(renderToString(createElement(Tooltip, { content: "Hint" }, createElement("button", null, "Action"))).includes("Action"));
const tooltipButton = renderToString(createElement(Button,{title:"Copy"},"Action"));
assert.ok(!tooltipButton.includes('title="Copy"'),"buttons must not retain native tooltips");
assert.ok(tooltipButton.includes('aria-label="Copy"'),"tooltip migration must preserve accessible names");
assert.ok(!renderToString(createElement(Tooltip,{content:undefined},createElement("button",null,"No hint"))).includes("data-state"),"empty tooltip content must not create a trigger");
for (const content of ["   ", [], createElement(Fragment, null, " ")]) {
  assert.ok(!renderToString(createElement(Tooltip,{content},createElement("button",null,"No hint"))).includes("data-state"),"empty fragments and whitespace must not create a tooltip");
}
assert.ok(!tooltipButton.includes("data-state"),"text buttons must not gain redundant automatic tooltips");
assert.ok(renderToString(createElement(Button,{title:"Copy",size:"icon"},createElement("svg"))).includes("data-state"),"icon buttons must retain shared tooltips");
import { SettingsPanel } from "../dist/settings.js";
import { TokenActivity } from "../dist/agent.js";
import { catalog } from "../dist/catalog.js";
assert.equal(new Set(catalog.map((item) => item.id)).size, catalog.length);
for (const file of await readdir("src")) if (/\.tsx?$/.test(file)) {
  const source = await readFile(`src/${file}`, "utf8");
  // Public data contracts are a declared dependency; runtime/desktop bindings are not.
  assert.ok(!/from\s+['"](?:electron|@yomni\/(?:plugin-sdk|desktop)|.*apps\/desktop)/.test(source), `host runtime dependency: ${file}`);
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
assert.ok(html.includes("yomni-scope") && html.includes("yomni-button") && html.includes("--yomni-accent"), "public markup and theme variables must use the Yomni namespace");
assert.ok(!/(?<![A-Za-z0-9])mu-/.test(html), "public markup must not emit the retired UI namespace");
assert.ok((await readFile("dist/styles.css", "utf8")).includes("@import"));
const activityStyles = await readFile("src/styles.css", "utf8");
for (const level of [0, 1, 2, 3, 4]) {
  assert.ok(activityStyles.includes(`background:var(--yomni-token-level-${level})`), `activity level ${level} must use theme color`);
}
assert.ok(activityStyles.includes("--yomni-token-level-4:var(--yomni-accent)"), "activity scale must follow theme accent");
console.log(`PASS: ${catalog.length} catalog entries, independent exports, SSR render.`);

function ReadContext() {
  const { locale, motion, density, theme, accent } = useUi();
  return createElement("output", null, [locale, motion, density, theme, accent].join("|"));
}
const inherited = renderToString(createElement(UiProvider, { locale: "en", motion: "reduced", density: "compact", theme: "dark", accent: "#8855cc" },
  createElement(UiProvider, null, createElement(ReadContext))));
assert.ok(inherited.includes("en|reduced|compact|dark|#8855cc"), "nested providers must preserve host preferences");
const overridden = renderToString(createElement(UiProvider, { locale: "en", motion: "reduced", density: "compact" },
  createElement(UiProvider, { locale: "zh-CN", appearance: { motion: "system", density: "comfortable" } }, createElement(ReadContext))));
assert.ok(overridden.includes("zh-CN|system|comfortable|system|#4141fd"), "explicit child preferences must override inheritance");
console.log("PASS: nested provider preference inheritance and explicit overrides.");
