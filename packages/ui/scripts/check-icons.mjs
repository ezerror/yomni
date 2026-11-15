import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PanelBottom, PanelRight, ChevronUp } from "lucide-react";
import * as icons from "../dist/icons.js";
import { Button } from "../dist/primitives.js";
import { ChatToolbarButton } from "../dist/chat.js";

const render = (Component, props = {}) =>
  renderToStaticMarkup(h(Component, props));
const glyphs = Object.entries(icons).filter(
  ([, component]) => component?.$$typeof === Symbol.for("react.forward_ref"),
);
assert(glyphs.length >= 184, "Keep the existing public icon catalog available");
for (const [name, Component] of glyphs) {
  for (const size of [14, 16, 20]) {
    const markup = render(Component, { size });
    assert.match(markup, /viewBox="0 0 24 24"/, name);
    assert.match(markup, new RegExp(`width="${size}"`), name);
    assert.match(markup, /data-icon-library="lucide"/, name);
    assert.match(markup, /stroke-width="1.5"/, name);
    assert.match(markup, /fill="none"/, name);
    assert.match(markup, /aria-hidden="true"/, name);
    assert.match(
      markup,
      /<(path|circle|rect|line|polyline|polygon|ellipse)\b/,
      name,
    );
  }
}
const outline = render(icons.Home);
assert.match(outline, /width="16"/);
assert.equal(
  render(icons.Home, { selected: true }).replace(
    ' data-icon-selected="true"',
    "",
  ),
  outline,
  "Selection retains the same outline and dimensions",
);
assert.equal(
  renderToStaticMarkup(
    h(icons.SelectedIconProvider, { active: true }, h(icons.Home)),
  ),
  render(icons.Home, { selected: true }),
);
assert.equal(
  renderToStaticMarkup(
    h(
      icons.SelectedIconProvider,
      { active: true },
      h(icons.Home, { selected: false }),
    ),
  ),
  outline,
);
assert.match(render(icons.Home, { weight: "fill" }), /fill="none"/);
for (const Component of [icons.Square, icons.Star]) {
  assert.match(
    render(Component, { fill: "currentColor" }),
    /fill="currentColor"/,
  );
}
assert.match(render(icons.Home, { weight: "bold" }), /stroke-width="2.5"/);
assert.match(render(icons.Home, { strokeWidth: 1.8 }), /stroke-width="1.8"/);
assert.match(render(icons.ArrowLeft, { mirrored: true }), /scale:-1 1/);
assert.doesNotMatch(
  render(icons.PanelRight),
  /scale:|rotate:/,
  "Use Lucide's native panel orientation",
);
const paths = (markup) =>
  markup.slice(markup.indexOf(">") + 1, markup.lastIndexOf("</svg>"));
for (const [publicIcon, nativeIcon] of [
  [icons.PanelRight, PanelRight],
  [icons.PanelBottom, PanelBottom],
  [icons.ChevronUp, ChevronUp],
]) {
  assert.equal(paths(render(publicIcon)), paths(render(nativeIcon)));
}
for (const props of [{ "aria-label": "Home" }, { alt: "Home" }]) {
  const markup = render(icons.Home, props);
  assert.match(markup, /aria-label="Home"/);
  assert.doesNotMatch(markup, /aria-hidden="true"/);
}
for (const Component of [Button, ChatToolbarButton]) {
  for (const pressed of [false, true]) {
    const markup = renderToStaticMarkup(
      h(Component, { "aria-pressed": pressed }, h(icons.Home)),
    );
    assert.match(markup, /fill="none"/);
    assert.match(markup, /stroke-width="1.5"/);
  }
}
console.log(
  `PASS: ${glyphs.length} Lucide icons at 14/16/20px, consistent strokes, native orientation, selection and accessible labels.`,
);
