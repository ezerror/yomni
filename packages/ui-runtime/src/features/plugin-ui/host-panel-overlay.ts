import tooltipCss from "@yomni/ui/tooltip.css?inline";
import { focusRingReset } from "@yomni/ui/public-dialog-styles";
import { createHostPanelMenu } from "./host-panel-menu";
/** Shared host DOM overlay plane. Mirror scoped styles without moving any live page. */
export function createHostPanelOverlay(source: ShadowRoot) {
  const host = document.createElement("div");
  host.dataset.hostPanelOverlay = "";
  Object.assign(host.style, {
    position: "fixed",
    inset: "0",
    zIndex: "2147483500",
    pointerEvents: "none",
  });
  // Mirrored :host rules carry theme tokens, but must never paint a full-window panel.
  for (const [key, value] of Object.entries({
    background: "transparent",
    border: "0",
    boxShadow: "none",
    padding: "0",
    margin: "0",
    overflow: "visible",
    transform: "none",
  }))
    host.style.setProperty(
      key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
      value,
      "important",
    );
  const shadow = host.attachShadow({ mode: "open" });
  const styles = document.createElement("div");
  const portal = document.createElement("div");
  portal.style.cssText = "position:absolute;inset:0;pointer-events:none";
  const interactionStyle = document.createElement("style");
  interactionStyle.textContent =
    ".yomni-dialog,.yomni-dialog-overlay,.yomni-menu-surface{pointer-events:auto}" +
    tooltipCss +
    focusRingReset;
  const sync = () => {
    styles.replaceChildren(
      ...Array.from(source.querySelectorAll("style"), (node) =>
        node.cloneNode(true),
      ),
    );
  };
  shadow.append(styles, portal);
  document.body.append(host);
  const menu = createHostPanelMenu(portal);
  const containsStyle = (node: Node) =>
    node instanceof Element &&
    (node.tagName === "STYLE" || node.querySelector("style") !== null);
  const observer = new MutationObserver((records) => {
    if (
      records.some(
        (record) =>
          (record.target instanceof Element &&
            record.target.closest("style")) ||
          record.target.parentElement?.closest("style") ||
          (record.type === "childList" &&
            [...record.addedNodes, ...record.removedNodes].some(containsStyle)),
      )
    )
      sync();
  });
  // Empty portals should neither duplicate the panel stylesheet nor scan
  // every transcript mutation. Mutation observers run before the first paint.
  let watching = false;
  const contents = new MutationObserver(() => {
    if (watching === portal.hasChildNodes()) return;
    watching = !watching;
    if (watching) {
      sync();
      shadow.insertBefore(interactionStyle, portal);
      observer.observe(source, { childList: true, subtree: true, characterData: true });
    } else {
      observer.disconnect();
      interactionStyle.remove();
      styles.replaceChildren();
    }
  });
  contents.observe(portal, { childList: true });
  return {
    portal,
    shadow,
    host,
    menu: menu.api,
    dispose: () => {
      observer.disconnect();
      contents.disconnect();
      menu.dispose();
      host.remove();
    },
  };
}
