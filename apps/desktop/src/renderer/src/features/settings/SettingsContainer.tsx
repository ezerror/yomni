import type { ReactNode } from "react";
import { Dialog } from "@anypal/ui/dialog";
import { useTranslation } from "react-i18next";
import type { SettingsPresentation } from "../../app/settings-presentation";

export function SettingsContainer({
  presentation,
  onClose,
  children,
}: {
  presentation: SettingsPresentation;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("core");
  if (presentation === "page") return <>{children}</>;
  return (
    <Dialog
      className="settings-dialog"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("navigation.settings")}
      description={t("settings.generalDescription")}
    >
      {children}
    </Dialog>
  );
}
