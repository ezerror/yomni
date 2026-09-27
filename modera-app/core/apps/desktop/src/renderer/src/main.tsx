import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./i18n";
import "./styles.css";
import { WindowTitlebar } from "./app/WindowTitlebar";
import { initializeTheme } from "./app/theme";
import { DesktopAppearanceProvider } from "./app/DesktopAppearanceProvider";

initializeTheme();

const root = document.getElementById("root");
if (!root) throw new Error("Renderer root element is missing");

createRoot(root).render(
  <StrictMode>
    <WindowTitlebar />
    <DesktopAppearanceProvider><App /></DesktopAppearanceProvider>
  </StrictMode>,
);
