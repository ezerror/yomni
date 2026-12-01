import { UiProvider } from "@yomni/ui/provider";
import { useTranslation } from "react-i18next";
import { ConnectorSettingsPage } from "./ConnectorSettingsPage";

export function ConnectorWorkbench({
  projectId,
  sessionId,
  embedded = false,
  initialPage,
  onClose,
}: {
  projectId: string;
  sessionId?: string | undefined;
  embedded?: boolean;
  initialPage?: string | undefined;
  onClose?: (() => void) | undefined;
}) {
  const { i18n } = useTranslation("core");
  return (
    <UiProvider
      density="compact"
      locale={i18n.language.startsWith("zh") ? "zh-CN" : "en"}
      className={
        embedded
          ? "yomni-settings-codex"
          : "connectors-workbench desktop-settings-ui yomni-settings-codex"
      }
    >
      <main
        aria-label={i18n.language.startsWith("zh") ? "连接器" : "Connectors"}
      >
        <ConnectorSettingsPage
          key={JSON.stringify([projectId, sessionId, initialPage])}
          projectId={projectId}
          sessionId={sessionId}
          initialPage={initialPage}
          onClose={onClose}
        />
      </main>
    </UiProvider>
  );
}
