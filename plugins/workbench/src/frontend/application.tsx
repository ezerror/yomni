import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as ReactDom from "react-dom";
import * as ReactI18next from "react-i18next";
import * as UiRuntime from "@yomni/ui-runtime";
import * as Theme from "@yomni/ui-runtime/theme";
import * as PreferenceStorage from "@yomni/ui-runtime/preference-storage";
import { configurePluginModules } from "@yomni/ui/plugin-module";
import { focusRingReset } from "@yomni/ui/public-dialog-styles";
import { applicationPlatform } from "@yomni/plugin-sdk/application";
import { ApplicationPlatformProvider } from "@yomni/plugin-sdk/application-react-context";
import { ApplicationContribution, mountBrowserGuests } from "@yomni/ui-runtime";
import { i18n } from "./i18n";
import WorkspaceRoot from "./app/WorkspaceRoot";
import { WindowCaptionControls } from "./app/WindowCaptionControls";
import { DesktopAppearanceProvider } from "./app/DesktopAppearanceProvider";
import "@yomni/ui-runtime/styles.css";
import "@yomni/ui/scroll-area.css";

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
void platform.panelMenu.prepare("menu", "on-demand").catch(console.warn);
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

function WorkspacePresence({
  onChange,
  children,
}: {
  onChange(value: boolean): void;
  children: import("react").ReactNode;
}) {
  useEffect(() => {
    onChange(true);
    return () => onChange(false);
  }, [onChange]);
  return children;
}

function Application() {
  const [workspaceAvailable, setWorkspaceAvailable] = useState(false);
  const [accountReady, setAccountReady] = useState(false);
  const [layoutReady, setLayoutReady] = useState(false);
  const [effectsReady, setEffectsReady] = useState(false);
  const [accountKey, setAccountKey] = useState("");
  const accountChanged = useCallback((key: string) => {
    setAccountKey(key);
    setAccountReady(true);
  }, []);
  const layoutMounted = useCallback(() => setLayoutReady(true), []);
  const contentReady = workspaceAvailable ? layoutReady : accountReady;
  useEffect(() => {
    if (effectsReady) return;
    const ready = () => {
      platform.window.contentReady?.();
      setEffectsReady(true);
    };
    // Custom gates and workspaces can render independently of these callbacks.
    if (!contentReady) {
      const timer = setTimeout(ready, 2000);
      return () => clearTimeout(timer);
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(ready);
    });
    return () => cancelAnimationFrame(frame);
  }, [contentReady, effectsReady]);
  useEffect(() => {
    if (!effectsReady) return;
    const idle = window.requestIdleCallback(() => {
      void platform.panelMenu.prepare("menu", "eager").catch(console.warn);
    });
    return () => window.cancelIdleCallback(idle);
  }, [effectsReady]);
  const [notificationClientId] = useState(() => crypto.randomUUID());
  const workspace = (
    <WorkspacePresence onChange={setWorkspaceAvailable}>
      <ApplicationPlatformProvider platform={platform}>
        <WorkspaceRoot
          key={accountKey}
          accountKey={accountKey}
          notificationClientId={notificationClientId}
          onLayoutMounted={layoutMounted}
          interactionsReady={effectsReady}
        />
      </ApplicationPlatformProvider>
    </WorkspacePresence>
  );
  return (
    <>
      <ApplicationContribution
        slot="yomni.app-shell.account-gate"
        ownerProps={{ children: workspace, onAccountChange: accountChanged }}
        fallback={workspace}
      />
      <DesktopAppearanceProvider overlay>
        <WindowCaptionControls />
        {effectsReady && (
          <ApplicationContribution
            slot="yomni.app-shell.effects"
            ownerProps={{ workspaceAvailable }}
          />
        )}
        {effectsReady && !workspaceAvailable && (
          <ApplicationContribution slot="yomni.app-shell.public-interactions" />
        )}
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
