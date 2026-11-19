import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { Dialog } from "@yomni/ui/dialog";
import { preserveModelInputEscape } from "./ModelListEditor";

export function ModelServiceDialog({
  className = "",
  title,
  description,
  icon,
  busy,
  onClose,
  onSave,
  children,
}: {
  className?: string;
  title: string;
  description?: string | undefined;
  icon: ReactNode;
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
      className={`model-service-ui-dialog model-service-connection-dialog ${className}`}
      icon={icon}
      title={title}
      {...(description ? { description } : {})}
      onEscapeKeyDown={preserveModelInputEscape}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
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
