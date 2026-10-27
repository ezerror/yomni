import { App } from "./App";
import { WindowTitlebar } from "./WindowTitlebar";
import { DesktopAppearanceProvider } from "./DesktopAppearanceProvider";
import { PublicInteractions } from "../features/public-capabilities/PublicInteractions";

/** The sign-in window does not need the workspace and its editor dependencies. */
export default function WorkspaceRoot() {
  return (
    <>
      <WindowTitlebar />
      <DesktopAppearanceProvider>
        <App />
        <PublicInteractions />
      </DesktopAppearanceProvider>
    </>
  );
}
