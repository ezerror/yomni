import { useTranslation } from "react-i18next";
import type { ApplicationLayoutRegions } from "@yomni/contracts/application-ui";
import type { ReactNode } from "react";
import { ApplicationContribution } from "@yomni/ui-runtime";
import {
  ApplicationPlatformProvider,
  useApplicationPlatform,
} from "@yomni/plugin-sdk/application-react-context";
import { WindowTitlebar } from "./WindowTitlebar";
import { DesktopAppearanceProvider } from "./DesktopAppearanceProvider";
import { useWorkspaceModes } from "./workspace-modes";
import { Layout } from "../../layout";
import { WorkspaceStatusBar } from "./WorkspaceStatusBar";

/** The sign-in window does not need the workspace and its editor dependencies. */
export default function WorkspaceRoot({
  accountKey,
  notificationClientId,
  onLayoutMounted,
  interactionsReady,
}: {
  accountKey: string;
  notificationClientId: string;
  onLayoutMounted?: (() => void) | undefined;
  interactionsReady: boolean;
}) {
  const { i18n } = useTranslation();
  const platform = useApplicationPlatform();
  const modes = useWorkspaceModes(accountKey, "", i18n.language);
  return (
    <>
      <DesktopAppearanceProvider>
        <WindowTitlebar />
        <ApplicationContribution
          slot="yomni.app-shell.workspace"
          context={{ locale: i18n.language }}
          ownerProps={{
            accountKey,
            notificationClientId,
            modes,
            renderLayout: (regions: ApplicationLayoutRegions<ReactNode>) => (
              <Layout
                {...regions}
                onMounted={onLayoutMounted}
                renderStatusBar={(scope) => (
                  <ApplicationPlatformProvider platform={platform}>
                    <WorkspaceStatusBar {...scope} />
                  </ApplicationPlatformProvider>
                )}
              />
            ),
          }}
        />
        {interactionsReady && (
          <ApplicationContribution slot="yomni.app-shell.public-interactions" />
        )}
      </DesktopAppearanceProvider>
    </>
  );
}
