import { useId, useState } from "react";
import { Button } from "@anypal/ui/primitives";
import { Dialog } from "@anypal/ui/dialog";
import { useTranslation } from "react-i18next";

export function SectionNameDialog({
  initialName,
  onSave,
  onClose,
}: {
  initialName: string;
  onSave: (name: string) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const [name, setName] = useState(initialName);
  const formId = useId();
  return (
    <Dialog
      open
      title={t(
        initialName ? "sidebarSections.rename" : "sidebarSections.create",
      )}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={
        <>
          <Button onClick={onClose}>{t("sidebarSections.cancel")}</Button>
          <Button type="submit" form={formId} disabled={!name.trim()}>
            {t("sidebarSections.save")}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) onSave(name.trim());
        }}
      >
        <label className="sidebar-section-name">
          {t("sidebarSections.name")}
          <input
            autoFocus
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      </form>
    </Dialog>
  );
}
