import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./i18n";
import "./styles.css";
import { WindowTitlebar } from "./app/WindowTitlebar";
import { initializeTheme } from "./app/theme";

initializeTheme();

const root = document.getElementById("root");
if (!root) throw new Error("Renderer root element is missing");

createRoot(root).render(
  <StrictMode>
    <WindowTitlebar />
    <App />
  </StrictMode>,
);
