import { PublicTasks } from "./features/public-capabilities/PublicTasks";
import { PublicInteractions } from "./features/public-capabilities/PublicInteractions";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { CloseApplicationDialog } from "./app/CloseApplicationDialog";
import "./i18n";
import "./styles.css";
import "@modera/ui/scroll-area.css";
import { WindowTitlebar } from "./app/WindowTitlebar";
import { initializeTheme } from "./app/theme";
import { DesktopAppearanceProvider } from "./app/DesktopAppearanceProvider";
import { NotificationOverlay } from "./features/notifications/NotificationOverlay";
import { AccountGate } from "./features/accounts/AccountGate";
import { mountBrowserGuests } from "./features/plugin-ui/browser-guest-host";

const notificationOverlay = location.hash === "#notification-overlay";
const accountWindow = location.hash === "#account";
document.documentElement.classList.toggle("account-window", accountWindow);
if (!notificationOverlay) {
  initializeTheme();
}

const root = document.getElementById("root");
if (!root) throw new Error("Renderer root element is missing");
// Outside React StrictMode: an effect replay must never destroy live guest pages.
const disposeGuests =
  !notificationOverlay && !accountWindow ? mountBrowserGuests() : () => {};
if (import.meta.hot) import.meta.hot.dispose(disposeGuests);
window.addEventListener("pagehide", disposeGuests, { once: true });

createRoot(root).render(
  <StrictMode>
    {notificationOverlay ? (
      <NotificationOverlay />
    ) : (
      <>
        {accountWindow ? (
          <AccountGate />
        ) : (
          <AccountGate>
            <WindowTitlebar />
            <DesktopAppearanceProvider>
              <App />
              <PublicInteractions />
              <PublicTasks />
            </DesktopAppearanceProvider>
          </AccountGate>
        )}
        <CloseApplicationDialog />
      </>
    )}
  </StrictMode>,
);
