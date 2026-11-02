import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { CloseApplicationDialog } from "./app/CloseApplicationDialog";
import { DesktopAppearanceProvider } from "./app/DesktopAppearanceProvider";
import { focusRingReset } from "@anypal/ui/public-dialog-styles";
import "./i18n";
import "./styles.css";
import "@anypal/ui/scroll-area.css";
import { initializeTheme, mountAppearancePreferences } from "./app/theme";
import { AccountGate } from "./features/accounts/AccountGate";
import { mountBrowserGuests } from "./features/plugin-ui/browser-guest-host";
import Workspace from "./app/WorkspaceRoot";
import { WorkbenchServices } from "./WorkbenchServices";
import { applicationPlatform } from "@anypal/plugin-sdk/application";
import { workbenchArguments } from "./app/launch-arguments";

initializeTheme();

void applicationPlatform().panelMenu.prepare("menu").catch(console.warn);

const root = document.getElementById("root");
if (!root) throw new Error("Renderer root element is missing");
const focusStyle = document.createElement("style");
focusStyle.textContent = focusRingReset;
document.head.append(focusStyle);
// Outside React StrictMode: an effect replay must never destroy live guest pages.
const disposeGuests = mountBrowserGuests();
const disposeAppearance = mountAppearancePreferences();
const disposeArguments = workbenchArguments.mount(applicationPlatform().window);
if (import.meta.hot) import.meta.hot.dispose(disposeGuests);
if (import.meta.hot) import.meta.hot.dispose(disposeAppearance);
if (import.meta.hot) import.meta.hot.dispose(disposeArguments);
window.addEventListener("pagehide", disposeGuests, { once: true });
window.addEventListener("pagehide", disposeAppearance, { once: true });
window.addEventListener("pagehide", disposeArguments, { once: true });

createRoot(root).render(
  <StrictMode>
    <WorkbenchServices transport={applicationPlatform().services}>
      <AccountGate>
        <Suspense fallback={null}>
          <Workspace />
        </Suspense>
      </AccountGate>
      <DesktopAppearanceProvider overlay>
        <CloseApplicationDialog />
      </DesktopAppearanceProvider>
    </WorkbenchServices>
  </StrictMode>,
);
