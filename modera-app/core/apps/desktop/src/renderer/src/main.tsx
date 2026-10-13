import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { CloseApplicationDialog } from "./app/CloseApplicationDialog";
import "./i18n";
import "./styles.css";
import { WindowTitlebar } from "./app/WindowTitlebar";
import { initializeTheme } from "./app/theme";
import { DesktopAppearanceProvider } from "./app/DesktopAppearanceProvider";
import { NotificationOverlay } from "./features/notifications/NotificationOverlay";

const notificationOverlay = location.hash === "#notification-overlay";
if (!notificationOverlay) {
  initializeTheme();
  window.requestIdleCallback(() => {
    void window.modera.panelMenu.prepare().catch(console.error);
  });
}

const root = document.getElementById("root");
if (!root) throw new Error("Renderer root element is missing");

createRoot(root).render(
  <StrictMode>
    {notificationOverlay ? (
      <NotificationOverlay />
    ) : (
      <>
        <WindowTitlebar />
        <DesktopAppearanceProvider>
          <App />
          <CloseApplicationDialog />
        </DesktopAppearanceProvider>
      </>
    )}
  </StrictMode>,
);
