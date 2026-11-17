import React, { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { I18nextProvider } from "react-i18next";
import { UiProvider } from "@yomni/ui/provider";
import { Dialog } from "@yomni/ui/dialog";
import {
  Button,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@yomni/ui/primitives";
import { Combobox, MultiSelect } from "@yomni/ui";
import { Menu } from "@yomni/ui/menu";
import styles from "@yomni/ui/styles.css?inline";
import { ServiceProfileFields } from "../../../../plugins/models/ui/ServiceProfileFields";
import modelStyles from "../../../../plugins/models/ui/models.css?inline";

void i18n.init({
  lng: "en",
  keySeparator: false,
  resources: {
    en: {
      core: {
        "models.service": "Service",
        "settings.apiKey": "API key",
        "settings.apiKeyHint": "API key",
      },
    },
  },
});
const options = Array.from({ length: 80 }, (_, index) => ({
  value: `item-${index}`,
  label: `Option ${index}`,
}));
const params = new URLSearchParams(location.search);
function App({ external }: { external?: HTMLElement }) {
  const [theme, setTheme] = useState<"light" | "dark">(
    params.get("theme") === "dark" ? "dark" : "light",
  );
  const [outer, setOuter] = useState(false),
    [inner, setInner] = useState(false);
  const [picked, setPicked] = useState("none"),
    [selected, setSelected] = useState("item-0");
  const [multi, setMulti] = useState<readonly string[]>([]);
  const [kind, setKind] = useState("provider");
  const controls = (
    <>
      <div className="fixture-toolbar">
        {["provider", "select", "compound", "search", "multi", "menu"].map(
          (name) => (
            <Button key={name} onClick={() => setKind(name)}>
              {name}
            </Button>
          ),
        )}
      </div>
      {kind === "provider" ? (
        <ServiceProfileFields
          advanced={false}
          editor={
            {
              form: {
                purpose: "chat",
                providerId: "deepseek",
                name: "DeepSeek",
                baseUrl: "https://api.deepseek.com",
                apiKey: "",
              },
              update: () => {},
              applyPreset: setPicked,
            } as any
          }
        />
      ) : kind === "select" ? (
        <Select
          label="Long select"
          value={selected}
          options={options}
          onValueChange={setSelected}
        />
      ) : kind === "compound" ? (
        <Select value={selected} onValueChange={setSelected}>
          <SelectTrigger aria-label="Compound select">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : kind === "search" ? (
        <Combobox
          label="Search choices"
          size="small"
          options={options}
          value={selected}
          onValueChange={setSelected}
        />
      ) : kind === "multi" ? (
        <MultiSelect
          label="Multiple choices"
          size="small"
          options={options}
          value={multi}
          onValueChange={setMulti}
        />
      ) : (
        <Menu
          label="Actions"
          items={[{ label: "Choose entry", onSelect: () => setPicked("menu") }]}
        />
      )}
      <output data-picked>{picked}</output>
      <output data-selected>{selected}</output>
      <output data-multi>{multi.join(",")}</output>
      <div className="fixture-gap" />
    </>
  );
  const editor = (
    <Dialog
      open={inner}
      onOpenChange={setInner}
      title="Add AI service"
      size="wide"
      className="model-service-ui-dialog fixture-editor"
      footer={<Button onClick={() => setInner(false)}>Done</Button>}
    >
      <UiProvider
        className="inner-skin"
        theme={theme}
        style={
          {
            height: "100%",
            overflow: "hidden",
            "--fixture-theme": "kept",
          } as React.CSSProperties
        }
      >
        {controls}
      </UiProvider>
    </Dialog>
  );
  return (
    <I18nextProvider i18n={i18n}>
      <UiProvider
        theme={theme}
        locale="en"
        density="compact"
        portalContainer={external}
        className="yomni-settings-codex overlay-fixture"
      >
        <Button onClick={() => setOuter(true)}>Open settings</Button>
        <Button onClick={() => setInner(true)}>Open direct</Button>
        <Button
          onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        >
          Theme
        </Button>
        <input aria-label="Background field" />
        <Dialog
          open={outer}
          onOpenChange={setOuter}
          title="Settings"
          size="wide"
          className="fixture-settings-dialog"
        >
          <UiProvider theme={theme} className="yomni-settings-codex">
            <Button onClick={() => setInner(true)}>Add service</Button>
            {outer ? editor : null}
          </UiProvider>
        </Dialog>
        {!outer ? editor : null}
      </UiProvider>
    </I18nextProvider>
  );
}
const host = document.getElementById("root")!;
const fixtureStyles = document.getElementById("fixture-styles")!.textContent;
const root = params.has("shadow") ? host.attachShadow({ mode: "open" }) : host;
const style = document.createElement("style");
style.textContent = styles + modelStyles + fixtureStyles;
const node = document.createElement("div");
root.append(style, node);
let external: HTMLElement | undefined;
if (params.has("external")) {
  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;inset:0;pointer-events:none;z-index:2147483500";
  const shadow = overlay.attachShadow({ mode: "open" });
  const css = document.createElement("style");
  css.textContent = styles + modelStyles + fixtureStyles;
  external = document.createElement("div");
  external.style.cssText = "position:absolute;inset:0;pointer-events:none";
  shadow.append(css, external);
  document.body.append(overlay);
}
createRoot(node).render(
  <StrictMode>
    <App {...(external ? { external } : {})} />
  </StrictMode>,
);
