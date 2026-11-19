import { useEffect, useRef, type ReactNode } from "react";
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
  footerStart,
  viewKey = "",
  saveLabel,
}: {
  className?: string;
  title: string;
  description?: string | undefined;
  icon: ReactNode;
  busy: boolean;
  onClose(): void;
  onSave(): void;
  children: ReactNode;
  footerStart?: ReactNode;
  viewKey?: string;
  saveLabel?: string | undefined;
}) {
  const { t } = useTranslation("core");
  const fields = useRef<HTMLFieldSetElement>(null);
  const previousView = useRef(viewKey);
  useEffect(() => {
    const previous = previousView.current;
    previousView.current = viewKey;
    if (previous === viewKey) return;
    const target = viewKey
      ? fields.current?.querySelector<HTMLElement>("input, button")
      : Array.from(
          fields.current?.querySelectorAll<HTMLElement>("[data-model-id]") ??
            [],
        )
          .find((row) => row.dataset.modelId === previous)
          ?.querySelector<HTMLElement>(".yomni-model-card-title");
    fields.current?.closest(".yomni-dialog-body")?.scrollTo(0, 0);
    target?.focus({ preventScroll: true });
  }, [viewKey]);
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
      footerStart={footerStart}
      footer={
        <>
          <Button variant="quiet" disabled={busy} onClick={onClose}>
            {t("settings.cancel")}
          </Button>
          <Button variant="primary" disabled={busy} onClick={onSave}>
            {saveLabel ?? t("models.saveService")}
          </Button>
        </>
      }
    >
      <fieldset
        ref={fields}
        className="model-service-editor-fields"
        disabled={busy}
      >
        {children}
      </fieldset>
    </Dialog>
  );
}
