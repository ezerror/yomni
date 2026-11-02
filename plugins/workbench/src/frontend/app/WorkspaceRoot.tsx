import { lazy, Suspense } from "react";
import { WindowTitlebar } from "./WindowTitlebar";
import { DesktopAppearanceProvider } from "./DesktopAppearanceProvider";
import { PublicInteractions } from "../features/public-capabilities/PublicInteractions";
import { NotificationPresenter } from "../features/notifications/NotificationPresenter";
import { SshHostKeyRequests } from "../features/projects/SshHostKeyRequests";

const App = lazy(() =>
  import("./App").then((module) => ({ default: module.App })),
);

/** The sign-in window does not need the workspace and its editor dependencies. */
export default function WorkspaceRoot() {
  return (
    <>
      <WindowTitlebar />
      <DesktopAppearanceProvider>
        <Suspense
          fallback={<main className="shell" role="status" aria-label="PAL" />}
        >
          <App />
        </Suspense>
        <PublicInteractions />
        <NotificationPresenter />
        <SshHostKeyRequests />
      </DesktopAppearanceProvider>
    </>
  );
}
