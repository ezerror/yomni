import { Button } from "../dist/primitives.js";
import { ChatToolbarButton } from "../dist/chat.js";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HouseIcon } from "@phosphor-icons/react/dist/csr/House";
import { Home, SelectedIconProvider } from "../dist/icons.js";

const outline = renderToStaticMarkup(h(Home, { size: 18 }));
const filled = renderToStaticMarkup(h(Home, { size: 18, selected: true }));
assert.match(outline, /data-icon-weight="regular"/);
assert.match(filled, /data-icon-weight="fill"/);
assert.match(outline, /width="18"/);
assert.match(outline, /aria-hidden="true"/);
const shape = (markup) => markup.replace(/ data-icon-weight="[^"]*"/, "");
assert.notEqual(
  shape(outline),
  shape(filled),
  "Selection must change the actual glyph",
);
assert.equal(
  renderToStaticMarkup(
    h(SelectedIconProvider, { active: true }, h(Home, { size: 18 })),
  ),
  filled,
);
assert.equal(
  renderToStaticMarkup(
    h(
      SelectedIconProvider,
      { active: true },
      h(Home, { size: 18, selected: false }),
    ),
  ),
  outline,
);
assert.match(
  renderToStaticMarkup(
    h(SelectedIconProvider, { active: true }, h(Home, { weight: "bold" })),
  ),
  /data-icon-weight="bold"/,
);
assert.equal(
  renderToStaticMarkup(h(SelectedIconProvider, { active: true }, h(HouseIcon))),
  renderToStaticMarkup(h(HouseIcon, { weight: "fill" })),
);
assert.match(
  renderToStaticMarkup(h(Home, { "aria-label": "Home" })),
  /aria-label="Home"/,
);
assert.doesNotMatch(
  renderToStaticMarkup(h(Home, { "aria-label": "Home" })),
  /aria-hidden="true"/,
);
console.log(
  "PASS: real outline/fill glyphs, explicit overrides, native Phosphor inheritance and accessible labels.",
);

for (const Component of [Button, ChatToolbarButton]) {
  assert.match(
    renderToStaticMarkup(h(Component, { "aria-pressed": true }, h(Home))),
    /data-icon-weight="fill"/,
  );
  assert.match(
    renderToStaticMarkup(h(Component, { "aria-pressed": false }, h(Home))),
    /data-icon-weight="regular"/,
  );
}
