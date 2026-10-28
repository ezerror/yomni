import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { CloseApplicationDialog } from "./app/CloseApplicationDialog";
import { DesktopAppearanceProvider } from "./app/DesktopAppearanceProvider";
import { focusRingReset } from "@anypal/ui/public-dialog-styles";
import "./i18n";
import "./styles.css";
import "@anypal/ui/scroll-area.css";
import { initializeTheme } from "./app/theme";
import { AccountGate } from "./features/accounts/AccountGate";
import { mountBrowserGuests } from "./features/plugin-ui/browser-guest-host";

const Workspace = lazy(() => import("./app/WorkspaceRoot"));
const NotificationOverlay = lazy(() =>
  import("./features/notifications/NotificationOverlay").then((module) => ({
    default: module.NotificationOverlay,
  })),
);

const notificationOverlay = location.hash === "#notification-overlay";
const accountWindow = location.hash === "#account";
document.documentElement.classList.toggle("account-window", accountWindow);
if (!notificationOverlay) {
  initializeTheme();
}

const root = document.getElementById("root");
if (!root) throw new Error("Renderer root element is missing");
const focusStyle = document.createElement("style");
focusStyle.textContent = focusRingReset;
document.head.append(focusStyle);
// Outside React StrictMode: an effect replay must never destroy live guest pages.
const disposeGuests =
  !notificationOverlay && !accountWindow ? mountBrowserGuests() : () => {};
if (import.meta.hot) import.meta.hot.dispose(disposeGuests);
window.addEventListener("pagehide", disposeGuests, { once: true });

createRoot(root).render(
  <StrictMode>
    {notificationOverlay ? (
      <Suspense fallback={null}>
        <NotificationOverlay />
      </Suspense>
    ) : (
      <>
        {accountWindow ? (
          <AccountGate />
        ) : (
          <AccountGate>
            <Suspense fallback={null}>
              <Workspace />
            </Suspense>
          </AccountGate>
        )}
        <DesktopAppearanceProvider overlay>
          <CloseApplicationDialog />
        </DesktopAppearanceProvider>
      </>
    )}
  </StrictMode>,
);
