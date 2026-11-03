import { Button } from "@anypal/ui/primitives";
import { Dialog } from "@anypal/ui/dialog";
import { useTranslation } from "react-i18next";

export function ProjectRemoveDialog({
  name,
  close,
  confirm,
}: {
  name: string;
  close(): void;
  confirm(): void;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      className="project-remove-dialog"
      title={`${t("project.remove")} · ${name}`}
      footer={
        <>
          <Button autoFocus onClick={close}>
            {t("trust.cancel")}
          </Button>
          <Button className="danger-text" onClick={confirm}>
            {t("project.remove")}
          </Button>
        </>
      }
    >
      <p>{t("project.removeConfirm")}</p>
    </Dialog>
  );
}
