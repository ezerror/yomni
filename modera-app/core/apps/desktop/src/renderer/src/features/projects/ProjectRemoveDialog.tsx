import { useEffect, useRef } from "react";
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
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="project-remove-dialog"
      onCancel={close}
      aria-labelledby="project-remove-title"
    >
      <h2 id="project-remove-title">
        {t("project.remove")} · {name}
      </h2>
      <p>{t("project.removeConfirm")}</p>
      <footer>
        <button autoFocus onClick={close}>
          {t("trust.cancel")}
        </button>
        <button className="danger-text" onClick={confirm}>
          {t("project.remove")}
        </button>
      </footer>
    </dialog>
  );
}
