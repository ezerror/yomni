import { App } from "./App";
import { WindowTitlebar } from "./WindowTitlebar";
import { DesktopAppearanceProvider } from "./DesktopAppearanceProvider";
import { PublicInteractions } from "../features/public-capabilities/PublicInteractions";
import { PublicTasks } from "../features/public-capabilities/PublicTasks";

/** The sign-in window does not need the workspace and its editor dependencies. */
export default function WorkspaceRoot() {
  return (
    <>
      <WindowTitlebar />
      <DesktopAppearanceProvider>
        <App />
        <PublicInteractions />
        <PublicTasks />
      </DesktopAppearanceProvider>
    </>
  );
}
