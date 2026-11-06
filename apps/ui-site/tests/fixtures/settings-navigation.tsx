import React, { StrictMode, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { UiProvider } from "@anypal/ui/provider";
import { SettingsWorkspace } from "@anypal/ui/settings-workspace";
import { Box } from "@anypal/ui/icons";
import { Button } from "@anypal/ui/primitives";
import { Dialog } from "@anypal/ui/dialog";
import "@anypal/ui/styles.css";
import { SettingsNavigation } from "../../../../plugins/settings/ui/SettingsNavigation";
import "../../../../plugins/settings/ui/settings.css";

const pages = [
  ["general", "General"],
  ["theme", "Appearance"],
  ["network", "Network proxy"],
  ["approvals", "Action approvals"],
  ["notifications", "Notifications"],
  ["plugin:terminal", "Terminal"],
  ["plugin:browser", "Browser"],
];
function Surface({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return new URLSearchParams(location.search).has("modal") ? (
    <Dialog
      title="Settings"
      open={open}
      onOpenChange={setOpen}
      className="settings-dialog"
    >
      {children}
    </Dialog>
  ) : (
    children
  );
}
function Fixture() {
  const [theme, setTheme] = useState<"light" | "dark">(
    new URLSearchParams(location.search).get("theme") === "dark"
      ? "dark"
      : "light",
  );
  const [locale, setLocale] = useState("en");
  const [section, setSection] = useState("general");
  const [terminal, setTerminal] = useState(true);
  const [added, setAdded] = useState(false);
  const entries = [
    ...pages,
    ...(added ? [["plugin:extra", "Extra plugin"]] : []),
  ]
    .filter(([id]) => terminal || id !== "plugin:terminal")
    .map(([id, label]) => ({
      id: id!,
      section: id!,
      label: label!,
      icon: <Box size={16} />,
    }));
  return (
    <UiProvider
      theme={theme}
      locale={locale === "en" ? "en" : "zh-CN"}
      density="compact"
    >
      <div className="fixture">
        <div className="fixture-tools">
          <Button
            onClick={() =>
              setTheme((value) => (value === "dark" ? "light" : "dark"))
            }
          >
            Theme
          </Button>
          <Button
            onClick={() =>
              setLocale((value) => (value === "en" ? "zh-CN" : "en"))
            }
          >
            Language
          </Button>
          <Button onClick={() => setTerminal((value) => !value)}>
            Toggle terminal
          </Button>
          <Button onClick={() => setAdded(true)}>Install extra</Button>
          <Button onClick={() => setSection("notifications")}>
            Open from message center
          </Button>
        </div>
        <Surface>
          <UiProvider
            className="desktop-settings-ui mu-settings-codex"
            theme={theme}
            locale={locale === "en" ? "en" : "zh-CN"}
            density="compact"
          >
            <SettingsWorkspace
              title="Settings"
              showHeader={false}
              sidebar={
                <SettingsNavigation
                  entries={entries}
                  section={section}
                  locale={locale}
                  onSelect={setSection}
                />
              }
            >
              <div className="fixture-content">
                <h2 data-current>
                  {pages.find(([id]) => id === section)?.[1] ?? "Extra plugin"}
                </h2>
                <input
                  aria-label="Page setting"
                  defaultValue="Keep this value"
                  key={section}
                />
              </div>
            </SettingsWorkspace>
          </UiProvider>
        </Surface>
      </div>
    </UiProvider>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
);
