import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import * as ReactDom from "react-dom";
import * as ReactI18next from "react-i18next";
import * as UiRuntime from "@anypal/ui-runtime";
import * as Theme from "@anypal/ui-runtime/theme";
import * as PreferenceStorage from "@anypal/ui-runtime/preference-storage";
import { configurePluginModules } from "@anypal/ui/plugin-module";
import { focusRingReset } from "@anypal/ui/public-dialog-styles";
import { applicationPlatform } from "@anypal/plugin-sdk/application";
import { ApplicationPlatformProvider } from "@anypal/plugin-sdk/application-react-context";
import {
  ApplicationContribution,
  mountBrowserGuests,
} from "@anypal/ui-runtime";
import { i18n } from "./i18n";
import WorkspaceRoot from "./app/WorkspaceRoot";
import { DesktopAppearanceProvider } from "./app/DesktopAppearanceProvider";
import "@anypal/ui-runtime/styles.css";
import "@anypal/ui/scroll-area.css";

const platform = applicationPlatform();
configurePluginModules({
  reactDom: ReactDom,
  reactI18next: ReactI18next,
  i18next: i18n,
  uiRuntime: {
    ...UiRuntime,
    theme: Theme,
    preferenceStorage: PreferenceStorage,
  },
});
Theme.initializeTheme(platform);
void platform.panelMenu.prepare("menu").catch(console.warn);
const root = document.getElementById("root");
if (!root) throw new Error("Renderer root element is missing");
const focusStyle = document.createElement("style");
focusStyle.textContent = focusRingReset;
document.head.append(focusStyle);
// Native guest elements live outside React's effect replay.
const disposeGuests = mountBrowserGuests(platform);
const disposeAppearance = Theme.mountAppearancePreferences(platform);
for (const dispose of [disposeGuests, disposeAppearance]) {
  if (import.meta.hot) import.meta.hot.dispose(dispose);
  window.addEventListener("pagehide", dispose, { once: true });
}

function Application() {
  const [accountKey, setAccountKey] = useState("");
  const [notificationClientId] = useState(() => crypto.randomUUID());
  const workspace = (
    <ApplicationPlatformProvider platform={platform}>
      <WorkspaceRoot
        key={accountKey}
        accountKey={accountKey}
        notificationClientId={notificationClientId}
      />
    </ApplicationPlatformProvider>
  );
  return (
    <>
      <ApplicationContribution
        slot="pal.app-shell.account-gate"
        ownerProps={{ children: workspace, onAccountChange: setAccountKey }}
        fallback={workspace}
      />
      <DesktopAppearanceProvider overlay>
        <ApplicationContribution slot="pal.app-shell.effects" />
        <ApplicationContribution slot="pal.app-shell.public-interactions" />
      </DesktopAppearanceProvider>
    </>
  );
}

createRoot(root).render(
  <StrictMode>
    <ReactI18next.I18nextProvider i18n={i18n}>
      <ApplicationPlatformProvider platform={platform}>
        <Application />
      </ApplicationPlatformProvider>
    </ReactI18next.I18nextProvider>
  </StrictMode>,
);
