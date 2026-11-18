import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import { Dialog } from "@yomni/ui/dialog";
import { preserveModelInputEscape } from "./ModelListEditor";

export function ModelServiceDialog({
  title,
  description,
  icon,
  enabledCount,
  busy,
  onClose,
  onSave,
  children,
}: {
  title: string;
  description: string;
  icon: ReactNode;
  enabledCount: number;
  busy: boolean;
  onClose(): void;
  onSave(): void;
  children: ReactNode;
}) {
  const { t } = useTranslation("core");
  return (
    <Dialog
      open
      size="wide"
      className="model-service-ui-dialog"
      icon={icon}
      title={title}
      description={description}
      onEscapeKeyDown={preserveModelInputEscape}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      footerStart={
        <span className="service-selection-count">
          <Check size={14} />
          {t("models.enabledCount", { count: enabledCount })}
        </span>
      }
      footer={
        <>
          <Button variant="quiet" disabled={busy} onClick={onClose}>
            {t("settings.cancel")}
          </Button>
          <Button variant="primary" disabled={busy} onClick={onSave}>
            {t("models.saveService")}
          </Button>
        </>
      }
    >
      <fieldset className="model-service-editor-fields" disabled={busy}>
        {children}
      </fieldset>
    </Dialog>
  );
}
