import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Button } from "@yomni/ui/primitives";
import { requestSettingsNavigation } from "@yomni/ui/settings";
import { ApplicationContribution, usePluginUi } from "@yomni/ui-runtime";
import { toolSettingsPage, type ToolSetupSettingsTarget } from "./tool-setup";

const copy = {
  en: {
    action: "Open connection",
    title: "Tool settings",
    unavailable: "Tool settings are unavailable. Check that the provider is enabled, then try again.",
  },
  zh: {
    action: "打开连接器",
    title: "工具设置",
    unavailable: "工具设置暂时不可用。请确认提供方已启用后重试。",
  },
};

export function ToolSetupAction({ target }: { target: ToolSetupSettingsTarget }) {
  const { projectId, sessionId, resolveProjectId } = usePluginUi({ select: "scope" });
  const { i18n } = useTranslation();
  const language = i18n.language.startsWith("zh") ? "zh" : "en";
  const scopedProjectId = resolveProjectId(projectId);
  const scopeKey = JSON.stringify([
    scopedProjectId,
    sessionId,
    target.owner,
    target.page,
  ]);
  const [openedScope, setOpenedScope] = useState<string>();
  if (!sessionId) return null;
  const open = openedScope === scopeKey;
  const close = () =>
    requestSettingsNavigation(() => setOpenedScope(undefined));
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpenedScope(scopeKey)}
      >
        {copy[language].action}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={copy[language].title}
        size="wide"
      >
        {open && (
          <ApplicationContribution
            key={scopeKey}
            {...toolSettingsPage}
            context={{
              locale: i18n.language,
              ...(scopedProjectId ? { projectId: scopedProjectId } : {}),
              sessionId,
            }}
            ownerProps={{
              locale: i18n.language,
              projectId: scopedProjectId,
              sessionId,
              toolSetupOwner: target.owner,
              initialPage: target.page,
              onClose: close,
            }}
            fallback={
              <DialogNotice tone="error">{copy[language].unavailable}</DialogNotice>
            }
          />
        )}
      </Dialog>
    </>
  );
}
