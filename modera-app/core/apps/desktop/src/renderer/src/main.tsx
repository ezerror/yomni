import { PanelMenuOverlay } from "./features/panels/PanelMenuOverlay";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./i18n";
import "./styles.css";
import { WindowTitlebar } from "./app/WindowTitlebar";
import { initializeTheme } from "./app/theme";
import { DesktopAppearanceProvider } from "./app/DesktopAppearanceProvider";
import { NotificationOverlay } from "./features/notifications/NotificationOverlay";

const notificationOverlay = location.hash === "#notification-overlay";
const panelMenuOverlay = location.hash === "#panel-menu-overlay";
if (!notificationOverlay && !panelMenuOverlay) initializeTheme();

const root = document.getElementById("root");
if (!root) throw new Error("Renderer root element is missing");

createRoot(root).render(
  <StrictMode>
    {panelMenuOverlay ? (
      <PanelMenuOverlay />
    ) : notificationOverlay ? (
      <NotificationOverlay />
    ) : (
      <>
        <WindowTitlebar />
        <DesktopAppearanceProvider>
          <App />
        </DesktopAppearanceProvider>
      </>
    )}
  </StrictMode>,
);
